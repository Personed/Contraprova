import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixture, oldBase, newBase } from './checks-fixture.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { measureJob } from '../worker.mjs'
import { git } from '../lib/runner.mjs'
import { annotationsFor } from '../platform/check-feedback.mjs'
import { audit } from '../lib/audit.mjs'
import { isolatedPostgres, pgOnly } from './postgres.mjs'
import { github } from '../platform/github.mjs'

const first = 'c'.repeat(40)
const second = 'd'.repeat(40)
const link = { installation: { id: 2 }, repository: { id: 3, full_name: 'Org/fixture' } }
const group = (head_sha = first) => ({
  head_ref: 'refs/heads/gh-readonly-queue/main/pr-2-abc',
  base_ref: 'refs/heads/main',
  base_sha: oldBase,
  head_sha,
})
const user = { id: 42, login: 'revisor', type: 'User' }
const reader = { id: 43, login: 'leitor', type: 'User' }
const reply = (data) => Response.json(data)
async function setup(t, comments = false, store) {
  const f = await fixture(t, store)
  const { remote, prs, send } = f
  const state = {
    ref: group(),
    files: [{ filename: 'a.js', patch: '+const total = 1' }],
    permission: 'write',
    feedback: [],
    writes: [],
    queryCount: 0,
    entries: prs.map((pr, index) => ({
      id: 'entry-' + pr.number,
      position: index + 1,
      headCommit: { oid: index ? first : '8'.repeat(40) },
      pullRequest: {
        number: pr.number,
        state: 'OPEN',
        isDraft: false,
        author: { login: 'dev' + pr.number },
        baseRefName: 'main',
        headRefOid: pr.head.sha,
        headRepository: { databaseId: 3 },
      },
    })),
  }
  remote.installation = {
    app_id: 111,
    app_slug: 'counter-test',
    permissions: {
      contents: 'read',
      metadata: 'read',
      checks: 'write',
      merge_queues: 'read',
      pull_requests: comments ? 'write' : 'read',
    },
    events: ['pull_request', 'push', 'merge_group', 'check_run'],
  }
  remote.respond = async (path, opts) => {
    const body = opts.body && JSON.parse(opts.body)
    if (path.includes('/git/ref/heads/gh-readonly-queue/')) {
      if (!state.ref || path !== '/repos/org/fixture/git/ref/' + state.ref.head_ref.slice(5))
        return new Response(null, { status: 404 })
      return reply({ ref: state.ref.head_ref, object: { type: 'commit', sha: state.ref.head_sha } })
    }
    if (path === '/graphql') {
      state.queryCount++
      assert.deepEqual(body.variables, { owner: 'org', name: 'fixture', branch: 'main' })
      assert.match(body.query, /mergeQueue\(/)
      return reply({
        data: { repository: { databaseId: 3, mergeQueue: { entries: { nodes: state.entries } } } },
      })
    }
    if (path.includes('/compare/')) {
      assert.equal(path, '/repos/org/fixture/compare/' + state.ref.base_sha + '...' + state.ref.head_sha)
      return reply({ status: 'ahead', merge_base_commit: { sha: state.ref.base_sha }, files: state.files })
    }
    if (path.endsWith('/collaborators/revisor/permission'))
      return reply({ permission: state.permission, user: state.actor ?? user })
    if (path.endsWith('/collaborators/leitor/permission')) return reply({ permission: 'read', user: reader })
    if (path.includes('/issues/')) {
      if (opts.method === 'GET') return reply(state.feedback)
      state.writes.push([opts.method, path, body.body])
      if (opts.method === 'POST') {
        const created = { ...body, id: 700 + state.feedback.length, performed_via_github_app: { id: 111 } }
        state.feedback.push(created)
        if (state.lostComment) {
          state.lostComment = false
          throw Error('resposta perdida')
        }
        return reply(created)
      }
      const item = state.feedback.find((x) => x.id === Number(path.split('/').at(-1)))
      if (!item) return new Response(null, { status: 404 })
      item.body = body.body
      return reply(item)
    }
  }
  const hook = (value = state.ref, delivery, action = 'checks_requested', binding = link) =>
    send('merge_group', { ...binding, action, merge_group: value }, delivery)
  const move = (sha = second) => {
    state.ref = group(sha)
    state.entries[1].headCommit.oid = sha
  }
  const claim = () => f.runner('claim', { protocol: 1, coverage: 1, mergeGroup: 1 })
  const begin = async () => {
    await hook()
    await f.drain()
    const job = await claim()
    assert.ok(job.id)
    return job
  }
  const repeat = (check = f.checks.find((c) => c.head_sha), changes = {}) =>
    send('check_run', {
      ...link,
      action: 'requested_action',
      requested_action: { identifier: 'counter-rerun' },
      sender: user,
      check_run: {
        id: check.id,
        head_sha: check.head_sha,
        name: check.name,
        external_id: check.external_id,
        app: { id: 111 },
      },
      ...changes,
    })
  return { ...f, q: state, hook, moveGroup: move, claimGroup: claim, begin, repeat }
}

test('#51 · uma fila com duas PRs mede a base e o SHA integrado uma única vez por composição', async (t) => {
  const f = await setup(t)
  assert.equal((await f.action('github-check')).mergeQueue, true)
  assert.ok((await f.hook(group(), 'id1')).ok)
  assert.ok((await f.hook(group(), 'id1')).duplicate)
  assert.ok((await f.hook(group(), 'id2')).duplicate)
  await f.drain()
  assert.equal(f.checks.length, 1)
  assert.equal(f.checks[0].head_sha, first)
  assert.match(f.checks[0].output.summary, /#1 @ 111111111111 \+ #2 @ 222222222222/)
  assert.ok((await f.claim()).incompatible)
  const job = await f.claimGroup()
  assert.equal(job.base, oldBase)
  assert.equal(job.heads.length, 1)
  assert.equal(job.heads[0].sha, first)
  assert.deepEqual(
    job.heads[0].members.map((m) => m.author),
    ['dev1', 'dev2'],
  )
  assert.equal((await f.complete(job)).status, 'passed')
  await f.drain()
  const result = f.checks.at(-1)
  assert.equal(result.id, f.checks[0].id)
  assert.equal(result.conclusion, 'success')
  assert.equal(result.actions[0].identifier, 'counter-rerun')
  assert.match(result.output.title, /Grupo da fila/)
  assert.match(result.output.summary, /2\/2/)
  assert.doesNotMatch(result.output.summary, /#undefined|queue:|PR individual/)
  assert.ok(f.q.queryCount >= 3)
  assert.ok((await f.hook(group(), 'id3')).duplicate)
  assert.equal((await f.state()).usage, 1)
  assert.equal(f.q.feedback.length, 0)
  const { q } = await openPanel(
    t,
    f.root,
    f.owner,
    f.root + '/#execucoes/' + f.p.id + '/' + (await f.state()).runs[0].id,
  )
  await until(() => q('.check-note'))
  assert.match(q('dialog').textContent, /Check da fila/)
  assert.doesNotMatch(q('dialog').textContent, /#undefined|#null/)
})

test('#51 · troca de HEAD cancela a reserva antiga e recusa os commits da geração anterior', async (t) => {
  const f = await setup(t)
  const old = await f.begin()
  f.moveGroup()
  await f.hook()
  await f.complete(old, 409)
  await f.drain()
  const fresh = await f.claimGroup()
  assert.notEqual(fresh.id, old.id)
  assert.equal(fresh.heads[0].sha, second)
  assert.equal(f.checks.findLast((c) => c.id === 100).conclusion, 'action_required')
  await f.complete({ ...fresh, heads: old.heads }, 409)
  await f.complete(fresh)
  await f.drain()
  assert.deepEqual(
    f.checks.filter((c) => c.conclusion === 'success').map((c) => c.id),
    [101],
  )
  assert.equal((await f.state()).usage, 2)
  assert.ok((await f.hook(group(first), 'exit-old', 'destroyed')).ignored)
})

test('#51 · remover e recolocar o mesmo SHA exige outra geração e a reentrega antiga não a aprova', async (t) => {
  const f = await setup(t)
  await f.hook(group(), 'event-before')
  await f.drain()
  const old = await f.claimGroup()
  await f.complete(old)
  await f.hook(group(), 'exit', 'destroyed')
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'action_required')
  assert.ok((await f.hook(group(), 'event-before')).duplicate)
  f.q.entries[1].id = 'reentry'
  await f.hook(group(), 'event-after')
  await f.drain()
  const next = await f.claimGroup()
  assert.notEqual(next.id, old.id)
  assert.equal(next.heads[0].members.at(-1).entry, 'reentry')
  assert.ok((await f.hook(group(), 'exit', 'destroyed')).duplicate)
  assert.ok((await f.complete(old)).duplicate)
  await f.drain()
  assert.ok(!f.checks.some((c) => c.conclusion === 'success'))
  await f.complete(next, 200, { 1: 999 })
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'failure')
  assert.equal((await f.state()).usage, 2)
})

test('#51 · revalida a fila antes e depois de um PATCH mesmo sem webhook', async (t) => {
  const f = await setup(t)
  const old = await f.begin()
  await f.complete(old)
  f.q.entries[0].pullRequest.headRefOid = '6'.repeat(40)
  await f.drain()
  assert.ok(!f.checks.some((c) => c.conclusion === 'success'))
  assert.equal(f.checks.at(-1).conclusion, 'action_required')
  await f.hook(group(), 'fresh')
  await f.drain()
  const job = await f.claimGroup()
  await f.complete(job)
  f.remote.duringSuccess = () => {
    f.q.ref = null
  }
  await f.drain()
  assert.equal(f.checks.at(-1).id, 101)
  assert.equal(f.checks.at(-1).conclusion, 'action_required')
  assert.ok((await f.claimGroup()).idle)
})

test('#51 · retirar uma PR, apagar a referência ou trocar a base invalida grupos sem afetar lotes alheios', async (t) => {
  const f = await setup(t)
  const a = await f.begin()
  await f.pull(0, 'dequeued')
  await f.drain()
  await f.complete(a, 409)
  const b = await f.begin()
  await f.send('push', {
    ...link,
    deleted: true,
    ref: group().head_ref,
    before: first,
    after: '0'.repeat(40),
  })
  await f.drain()
  await f.complete(b, 409)
  const c = await f.begin()
  await f.send('delete', { ...link, ref_type: 'branch', ref: group().head_ref.slice('refs/heads/'.length) })
  await f.drain()
  await f.complete(c, 409)
  const d = await f.begin()
  f.move(newBase)
  await f.push()
  await f.drain()
  await f.complete(d, 409)
  assert.equal((await f.state()).queueTotal, 0)
  assert.equal(f.checks.filter((c) => c.head_sha).length, 4)
})

test('#51 · push temporário com salto de SHA distingue atraso de atualização perdida', async (t) => {
  const f = await setup(t)
  await f.complete(await f.begin())
  await f.drain()
  const third = 'e'.repeat(40)
  const ref = group().head_ref
  const reads = f.q.queryCount
  await f.push(third, second, ref + '-outra')
  await f.drain()
  assert.equal(f.q.queryCount, reads)
  await f.push('7'.repeat(40), '6'.repeat(40), ref)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  f.moveGroup(third)
  // A entrega da troca de first para second se perdeu.
  await f.push(third, second, ref)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'action_required')
  assert.ok((await f.claimGroup()).idle)
  assert.equal((await f.state()).usage, 1)
  await f.hook()
  await f.drain()
  assert.equal((await f.claimGroup()).heads[0].sha, third)
  assert.equal((await f.state()).usage, 2)
})

test('#51 · recriação da referência com o mesmo SHA confere as entradas antes de manter o sucesso', async (t) => {
  const f = await setup(t)
  await f.complete(await f.begin())
  await f.drain()
  const creation = { ...link, ref: group().head_ref, before: '0'.repeat(40), after: first, created: true }
  await f.send('push', creation, 'initial')
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  f.q.entries[0].id = 'reentrada'
  await f.send('push', creation, 'reentry')
  assert.ok((await f.send('push', creation, 'reentry')).duplicate)
  await f.drain()
  assert.equal(f.checks.findLast((c) => c.id === 100).conclusion, 'action_required')
  assert.equal((await f.claimGroup()).heads[0].members[0].entry, 'reentrada')
  assert.equal((await f.state()).usage, 2)
})

test('#51 · aviso durante a releitura da fila exige conferir a composição mais recente', async (t) => {
  const f = await setup(t)
  await f.complete(await f.begin())
  await f.drain()
  const respond = f.remote.respond
  let changed = false
  f.remote.respond = async (path, opts) => {
    const response = await respond(path, opts)
    if (!changed && path === '/graphql') {
      changed = true
      f.q.entries[1].id = 'nova-entrada'
      await f.hook(group(), 'during-read')
    }
    return response
  }
  await f.hook(group(), 'before-read')
  await f.drain()
  assert.ok(changed)
  assert.equal(f.checks.findLast((c) => c.id === 100).conclusion, 'action_required')
  assert.equal((await f.claimGroup()).heads[0].members[1].entry, 'nova-entrada')
  assert.equal((await f.state()).usage, 2)
})

test('#51 · rejeita vínculos, referências e instalações incompatíveis antes de criar o Check', async (t) => {
  const f = await setup(t)
  for (const value of [
    { ...group(), base_ref: 'refs/heads/dev' },
    { ...group(), head_ref: 'refs/heads/main' },
    { ...group(), head_ref: 'refs/heads/gh-readonly-queue/main/../main' },
  ])
    assert.ok((await f.hook(value)).ignored)
  assert.ok(
    (await f.hook(group(), undefined, 'checks_requested', { ...link, installation: { id: 9 } })).ignored,
  )
  delete f.remote.installation.permissions.merge_queues
  assert.equal((await f.action('github-check')).mergeQueue, false)
  await f.hook()
  const now = Date.now() + 5000
  for (let n = 0; n < 3; n++) await f.api.github.tick(now + n * 90000)
  assert.equal((await f.state()).usage, 0)
  assert.equal(f.checks.length, 0)
  assert.equal(f.q.queryCount, 0)
})
test('#51 · a fila mantém um comentário por PR alvo e só anota linhas presentes, sem reenviar o diff', async (t) => {
  const f = await setup(t, true)
  f.q.files = [
    { filename: 'app.test.js', patch: "@@ -1 +9 @@\n+it.skip('texto-privado',()=>{})" },
    { filename: 'apagado.test.js', status: 'removed', patch: '-expect(a).toBe(true)' },
  ]
  assert.equal((await f.action('github-check')).comments, true)
  const job = await f.begin()
  assert.equal(f.q.feedback.length, 1)
  assert.match(f.q.feedback[0].body, /Em análise/)
  assert.deepEqual(f.q.writes[0].slice(0, 2), ['POST', '/repos/org/fixture/issues/2/comments'])
  const annotations = f.checks[0].output.annotations
  assert.equal(annotations.length, 1)
  assert.equal(annotations[0].path, 'app.test.js')
  assert.equal(annotations[0].start_line, 9)
  assert.equal(annotations[0].end_line, 9)
  assert.equal(annotations[0].annotation_level, 'failure')
  await f.complete(job, 200, { 1: 2 })
  await f.drain()
  assert.equal(f.q.feedback.length, 1)
  assert.match(f.q.feedback[0].body, /Divergiu/)
  assert.equal(f.checks.at(-1).output.annotations, undefined)
  assert.doesNotMatch(JSON.stringify([f.q.feedback, f.checks]), /texto-privado|it\.skip|@@ -1/)
  await f.hook(group(), 'queue-out', 'destroyed')
  await f.drain()
  assert.match(f.q.feedback[0].body, /desatualizada/)
  f.moveGroup()
  f.q.files = []
  await f.complete(await f.begin())
  await f.drain()
  assert.equal(f.q.feedback.length, 1)
  assert.match(f.q.feedback[0].body, /Aprovado/)
  assert.match(f.q.feedback[0].body, /dddddddddddd/)
  assert.equal(f.q.writes.filter(([op]) => op === 'POST').length, 1)
  const files = Array.from({ length: 75 }, (_, i) => ({
    filename: i + '.test.js',
    patch: '+test.skip("x",()=>{})',
  }))
  assert.ok(annotationsFor(audit(files), files).length <= 50)
})

test('#51 · resposta perdida na criação do comentário não duplica análise, Check ou mensagem', async (t) => {
  const f = await setup(t, true)
  f.q.lostComment = true
  const job = await f.begin()
  await f.complete(job)
  await f.drain()
  await f.api.github.tick(Date.now() + 60000)
  await f.drain()
  assert.equal(f.q.feedback.length, 1)
  assert.match(f.q.feedback[0].body, /Aprovado/)
  assert.equal(f.q.writes.filter(([op]) => op === 'POST').length, 1)
  assert.equal(f.checks.filter((c) => c.head_sha).length, 1)
  assert.equal((await f.state()).usage, 1)
})

test('#51 · comentário apagado é recuperado sem editar cópia alheia ou duplicar o POST perdido', async (t) => {
  const f = await setup(t, true)
  const job = await f.begin()
  const prior = f.q.feedback[0]
  const copy = { id: 999, body: prior.body, performed_via_github_app: { id: 222 } }
  f.q.feedback.splice(0, 1, copy)
  f.q.lostComment = true
  await f.complete(job)
  await f.drain()
  await f.api.github.tick(Date.now() + 60000)
  await f.drain()
  assert.equal(f.q.feedback.length, 2)
  assert.equal(copy.body, prior.body)
  assert.match(f.q.feedback[1].body, /Aprovado/)
  await f.hook(group(), 'leave', 'destroyed')
  await f.drain()
  assert.match(f.q.feedback[1].body, /desatualizada/)
  assert.equal(f.q.writes.at(-1)[1], '/repos/org/fixture/issues/comments/701')
  assert.equal(f.q.writes.filter(([op]) => op === 'POST').length, 2)
  assert.equal((await f.state()).usage, 1)
})

test('#51 · erro transitório ao editar comentário mantém o ID sem criar uma segunda mensagem', async (t) => {
  const f = await setup(t, true)
  const job = await f.begin()
  const respond = f.remote.respond
  let interrupted = false
  f.remote.respond = (path, opts) => {
    if (!interrupted && path.endsWith('/issues/comments/700') && opts.method === 'PATCH') {
      interrupted = true
      return new Response(null, { status: 503 })
    }
    return respond(path, opts)
  }
  await f.complete(job)
  await f.drain()
  assert.ok(interrupted)
  assert.match(f.q.feedback[0].body, /Em análise/)
  await f.api.github.tick(Date.now() + 60000)
  await f.drain()
  assert.match(f.q.feedback[0].body, /Aprovado/)
  assert.equal(f.q.writes.filter(([op]) => op === 'POST').length, 1)
})

test('#51 · pedido sem permissão não bloqueia a repetição de outro revisor na mesma geração', async (t) => {
  const f = await setup(t)
  await f.complete(await f.begin())
  await f.drain()
  assert.ok((await f.repeat(undefined, { sender: reader })).ok)
  assert.ok((await f.repeat()).ok)
  assert.ok((await f.repeat(undefined, { action: 'rerequested' })).duplicate)
  await f.drain()
  assert.equal(f.checks.findLast((c) => c.id === 100).conclusion, 'action_required')
  assert.ok((await f.claimGroup()).id)
  assert.ok((await f.claimGroup()).idle)
  assert.equal((await f.state()).usage, 2)
})

test('#51 · dois revisores autorizados com consultas sobrepostas geram uma única repetição', async (t) => {
  const f = await setup(t)
  await f.complete(await f.begin())
  await f.drain()
  const other = { ...user, id: 44, login: 'outro' }
  const respond = f.remote.respond
  let permissions = 0
  f.remote.respond = async (path, opts) => {
    if (path.endsWith('/permission')) {
      if (++permissions === 1) await f.api.github.tick()
      if (path.endsWith('/outro/permission')) return reply({ permission: 'write', user: other })
    }
    return respond(path, opts)
  }
  await f.repeat()
  await f.repeat(undefined, { sender: other })
  await f.drain()
  assert.equal(permissions, 2)
  assert.equal(f.checks.filter((c) => c.head_sha).length, 2)
  assert.equal((await f.state()).usage, 2)
})

test('#51 · repetição confere autor, instalação, aplicativo, Check e geração antes da nova cobrança', async (t) => {
  const f = await setup(t, true)
  const job = await f.begin()
  await f.complete(job)
  await f.drain()
  const prior = f.checks[0]
  for (const change of [
    { requested_action: { identifier: 'other' } },
    { sender: { ...user, type: 'Bot' } },
    { installation: { id: 99 } },
    { check_run: { ...prior, app: { id: 222 } } },
    { check_run: { ...prior, id: 333 } },
    { check_run: { ...prior, head_sha: second } },
    { check_run: { ...prior, external_id: 'outro' } },
  ])
    assert.ok((await f.repeat(prior, change)).ignored)
  f.q.permission = 'read'
  await f.repeat(prior, { action: 'rerequested' })
  await f.drain()
  assert.equal((await f.state()).usage, 1)
  f.q.permission = 'write'
  f.q.actor = { ...user, id: 999 }
  await f.repeat(prior, { sender: { ...user, extra: 'divergente' } })
  await f.drain()
  assert.equal((await f.state()).usage, 1)
  f.q.actor = user
  assert.ok((await f.repeat()).ok)
  assert.ok((await f.repeat()).duplicate)
  await f.drain()
  const fresh = await f.claimGroup()
  assert.notEqual(fresh.id, job.id)
  assert.equal(f.checks.findLast((c) => c.id === prior.id).conclusion, 'action_required')
  assert.equal((await f.state()).usage, 2)
  assert.ok((await f.repeat(prior, { sender: { ...user, extra: 'stale' } })).ignored)
  await f.complete(fresh)
  await f.drain()
  assert.equal(f.q.feedback.length, 1)
  assert.equal(f.checks.at(-1).id, 101)
})

test('#51 · PR normal também permite repetição autorizada sem aceitar o resultado de uma fila paralela', async (t) => {
  const f = await setup(t, true)
  const pr = await f.start()
  await f.complete(pr)
  await f.drain()
  const primary = f.checks[0]
  const groupJob = await f.begin()
  await f.complete(groupJob)
  await f.drain()
  assert.ok((await f.repeat(primary, { action: 'rerequested' })).ok)
  await f.drain()
  const next = await f.claim()
  assert.notEqual(next.id, pr.id)
  assert.equal(next.heads.length, 2)
  assert.equal(next.heads[0].pr, 1)
  assert.equal(f.checks.findLast((c) => c.id === 101).conclusion, 'success')
  assert.equal(f.q.feedback.length, 2)
  assert.equal((await f.state()).usage, 3)
})

test('#51 · publicação interrompida por alteração de autor, troca da instalação ou perda de permissão', async (t) => {
  for (const change of [
    (f) => {
      f.q.entries[0].pullRequest.author.login = 'outro'
    },
    (f) => {
      f.q.entries[0].pullRequest.headRepository.databaseId = 8
    },
    (f) => {
      f.remote.installation.id = 9
    },
    (f) => {
      f.remote.installation.permissions.checks = 'read'
    },
    (f) => {
      f.q.entries[1].position = 5
    },
    (f) => {
      f.remote.installation.suspended_at = '2026-01-01'
    },
  ]) {
    const f = await setup(t)
    const job = await f.begin()
    await f.complete(job)
    change(f)
    const at = Date.now() + 1000
    for (let i = 0; i < 8; i++) await f.api.github.tick(at + i * 90000)
    assert.ok(!f.checks.some((check) => check.conclusion === 'success'))
    assert.equal((await f.state()).usage, 1)
  }
})

test('#51 · o executor mede exatamente a ponta integrada e exige todos os autores autorizados', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'counter-queue-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  git(dir, 'init', '-q', '-b', 'main', repo)
  const commit = (name) => {
    writeFileSync(join(repo, name + '.txt'), name)
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', name)
    return git(repo, 'rev-parse', 'HEAD')
  }
  const base = commit('base')
  git(repo, 'switch', '-qc', 'change')
  commit('change')
  git(repo, 'switch', '-q', 'main')
  git(repo, 'merge', '--no-edit', '--no-ff', '-q', 'change')
  const sha = git(repo, 'rev-parse', 'HEAD')
  const adapter = join(dir, 'adapter.mjs')
  writeFileSync(
    adapter,
    "import {execFileSync} from 'node:child_process'\nconst id=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()\nconsole.log(" +
      JSON.stringify([base, sha]) +
      '.includes(id)?1200:0)',
  )
  const env = {
    CP_MODE: 'local-trusted',
    CP_REPO: repo,
    CP_GITHUB_REPO: 'org/fixture',
    CP_ADAPTER: adapter,
    CP_AUTHORS: 'dev1',
  }
  const job = {
    repo: 'org/fixture',
    base,
    heads: [{ sha, members: [{ author: 'dev1' }, { author: 'dev2' }] }],
    rules: [{ name: 'Commit do grupo', expected: 1200, unit: 'tokens', input: {} }],
  }
  assert.throws(() => measureJob(job, env), /CP_AUTHORS/)
  env.CP_AUTHORS = 'dev1,DEV2'
  const [report] = measureJob(job, env)
  assert.deepEqual(report.commits, [base, sha])
  assert.deepEqual(
    report.rows.map((r) => r.value),
    [1200, 1200],
  )
  assert.equal(git(repo, 'rev-parse', 'HEAD'), sha)
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.throws(() => measureJob({ ...job, heads: [{ sha, members: [] }] }, env), /CP_AUTHORS/)
  for (const mode of ['0', '1']) {
    const f = await setup(t)
    const { key } = await f.action('key')
    f.move(base)
    f.moveGroup(sha)
    f.q.ref.base_sha = base
    await f.hook()
    await f.drain()
    const { stdout } = await promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
      env: { PATH: process.env.PATH, ...env, CP_DISTRIBUTE: mode, CP_URL: f.root, CP_KEY: key },
      timeout: 30000,
    })
    assert.match(stdout, /passed/)
    await f.drain()
    assert.equal(f.checks[0].head_sha, sha)
    assert.equal(f.checks.at(-1).conclusion, 'success')
    assert.equal((await f.state()).usage, 1)
  }
})

test(
  '#51 · duas réplicas no PostgreSQL não reativam uma geração que saiu durante o PATCH',
  pgOnly,
  async (t) => {
    const { connect } = await isolatedPostgres(t)
    const f = await setup(t, true, await connect())
    const secondWorker = github(f.env, await connect(), f.fetcher)
    await f.complete(await f.begin())
    let changed = false
    f.remote.duringSuccess = async () => {
      if (changed) return
      changed = true
      await f.hook(group(), 'exit', 'destroyed')
      f.moveGroup()
      await f.hook(group(second), 'replacement')
      for (let i = 0; i < 10; i++) if (!(await secondWorker.tick())) break
      const next = await f.claimGroup()
      assert.equal(next.heads[0].sha, second)
      await f.complete(next)
      for (let i = 0; i < 10; i++) if (!(await secondWorker.tick())) break
    }
    await f.drain()
    assert.ok(changed)
    assert.equal(f.checks.findLast((c) => c.id === 100).conclusion, 'action_required')
    assert.equal(f.checks.findLast((c) => c.id === 101).conclusion, 'success')
    assert.equal(f.q.feedback.length, 1)
    assert.match(f.q.feedback[0].body, /dddddddddddd/)
    assert.equal((await f.state()).usage, 2)
  },
)
test('#51 · saída perdida diferencia a mesma ponta com outro ID de entrada e ignora push atrasado', async (t) => {
  const f = await setup(t, true)
  const job = await f.begin()
  await f.complete(job)
  await f.drain()
  await f.push('8'.repeat(40), '7'.repeat(40))
  assert.ok((await f.hook(group(), 'same-members')).duplicate)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  assert.equal((await f.state()).usage, 1)
  f.q.entries[0].id = 'another-entry'
  await f.hook(group(), 'next-entry')
  await f.drain()
  assert.equal(f.checks.findLast((c) => c.id === 100).conclusion, 'action_required')
  const fresh = await f.claimGroup()
  assert.equal(fresh.heads[0].members[0].entry, 'another-entry')
  assert.notEqual(fresh.id, job.id)
  assert.equal((await f.state()).usage, 2)
  assert.equal(f.q.feedback.length, 1)
  assert.match(f.q.feedback[0].body, /Em análise/)
})

test('#51 · sem regras a fila exige revisão mesmo se PRs aceitarem só auditoria', async (t) => {
  const f = await setup(t)
  await f.action('settings', { requireRuns: false, checkScope: 'individual' })
  await f.action('decide', { ruleId: f.ruleId, status: 'archived' })
  await f.pull()
  await f.drain()
  assert.equal(f.checks[0].conclusion, 'neutral')
  await f.hook()
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'action_required')
  assert.match(f.checks.at(-1).output.summary, /Configure executor/)
  assert.ok((await f.claimGroup()).idle)
})

test('#51 · a fila se recupera com nova entrega após falha de permissão e recusa repetição em andamento', async (t) => {
  const f = await setup(t)
  delete f.remote.installation.permissions.merge_queues
  await f.hook(group(), 'before-permission')
  const at = Date.now() + 1000
  for (let i = 0; i < 3; i++) await f.api.github.tick(at + i * 90000)
  f.remote.installation.permissions.merge_queues = 'read'
  assert.ok((await f.hook(group(), 'after-permission')).ok)
  await f.drain()
  const job = await f.claimGroup()
  assert.ok((await f.repeat()).ignored)
  await f.complete(job)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  assert.equal((await f.state()).usage, 1)
})
test('#51 · sem assinatura de Check run não oferece nem executa uma repetição', async (t) => {
  const f = await setup(t)
  f.remote.installation.events = ['pull_request', 'push', 'merge_group']
  assert.equal((await f.action('github-check')).repeat, false)
  await f.complete(await f.begin())
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  assert.deepEqual(f.checks.at(-1).actions, [])
  await f.repeat()
  await f.drain()
  assert.equal((await f.state()).usage, 1)
  assert.ok((await f.claimGroup()).idle)
})

test('#51 · compare no limite mantém uma pendência e ignora entradas posteriores ao grupo', async (t) => {
  const f = await setup(t)
  f.q.files = Array.from({ length: 300 }, (_, i) => ({ filename: 'src/a' + i + '.js', patch: '+const v=1' }))
  f.q.entries.push({ id: 'outra', position: 3, headCommit: { oid: second }, pullRequest: null })
  const job = await f.begin()
  assert.equal(job.heads[0].members.length, 2)
  assert.match(f.checks[0].output.summary, /1 pendente/)
  await f.complete(job)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'failure')
})

test('#52 · SHA do grupo não se confunde com a PR individual e perde a validade ao sair', async (t) => {
  const f = await setup(t)
  await f.complete(await f.begin())
  await f.drain()
  const read = (ref, status) => f.owner.request('inspect?p=' + f.p.id + '&ref=' + ref, null, status)
  const queue = await read('sha:' + first)
  assert.equal(queue.revision.group, first)
  assert.equal(queue.revision.pr, null)
  assert.equal(queue.freshness, 'current')
  await read('pr:2', 404)
  await f.hook(group(), 'leave', 'destroyed')
  const previous = await read(queue.revision.run)
  assert.equal(previous.freshness, 'stale')
  assert.deepEqual(previous.matrix, queue.matrix)
})
