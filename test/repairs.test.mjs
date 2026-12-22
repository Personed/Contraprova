import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, oldBase } from './checks-fixture.mjs'
import { pgOnly, isolatedPostgres } from './postgres.mjs'
import { lease } from './brain-helpers.mjs'
import { projectRequest } from '../platform/mcp.mjs'
import { client } from './mcp-client.mjs'
import { openPanel, until } from './panel-helpers.mjs'

const propose = 'propose_fix_v1'
const repo = 'org/fixture'
const file = 'src/total.js'
const head = '1'.repeat(40)
const tree = 'b'.repeat(40)
const blob = 'c'.repeat(40)
const nextTree = 'd'.repeat(40)
const commit = 'e'.repeat(40)
const before = 'return previous + total'
const after = 'return total /* <img src=x> */'
const source = 'function count(previous, total) { ' + before + ' }\n'
const policy = {
  action: 'enable',
  repo,
  agent: 'bia',
  paths: [file],
  approval: 'owner',
  maxAttempts: 2,
  maxCostCents: 40,
  ttlSeconds: 600,
}

async function scenario(t) {
  const pg = await isolatedPostgres(t)
  const f = await fixture(t, await pg.connect())
  const account = async (agent, access) => {
    const token = await f.action('mcp-token', { action: 'create', agent, access })
    return { ...client(f.root, token.key), token }
  }
  const a = await account('ana', 'coordinate')
  const b = await account('bia', 'handoff')
  const enable = (overrides, status) => f.action('repair-policy', { ...policy, ...overrides }, status)
  const stop = () => f.action('repair-policy', { action: 'stop' })
  const editor = f.browser()
  await editor.signup('editor')
  const { code } = await f.action('invite', { role: 'editor' })
  await editor.request('join', { code })
  editor.workspace = f.owner.workspace
  return { ...pg, ...f, a, b, account, enable, stop, editor }
}

async function transfer(f, reproduce = true) {
  f.prs[0].head.ref = 'feat/count'
  f.prs[0].base.repo = { id: 3 }
  const job = await f.start()
  await f.complete(job, 200, { 1: 2500, 3: 2500 })
  await f.drain()
  const {
    cases: [issue],
    runs: [run],
  } = await f.a.tool('get_project_context')
  const proof = {
    ruleId: run.ruleId,
    ruleRevision: run.ruleRevision,
    caseId: issue.id,
    caseRevision: issue.caseRevision,
    runId: run.id,
    runRevision: run.runRevision,
  }
  const d = await f.a.tool('register_decision', { key: 'd', text: 'Contagem duplicada', proof })
  await f.a.tool('create_task', { key: 't', decisionId: d.id, title: 'Investigar' })
  const task = await f.a.tool('claim_task', { key: 'lock', ttlSeconds: 300 })
  const { uri } = await f.a.tool('transfer_case_v1', {
    key: 'pass',
    ...lease(task),
    to: 'bia',
    maxMeasurements: 8,
    ttlSeconds: 240,
  })
  if (reproduce) {
    await f.b.tool('reproduce_case_v1', { uri })
    const check = await f.runner('claim', { protocol: 1, handoff: 1 })
    await f.complete(check, 200, { 1: 2500 })
    const { result } = await f.b.rpc('resources/read', { uri })
    assert.equal(JSON.parse(result.contents[0].text).status, 'reproduced')
  }
  const args = { uri, head, path: file, before, after, costCents: 25 }
  const send = (changes, status) => f.b.tool(propose, { ...args, ...changes }, status)
  const review = ({ id, digest }, action = 'approve', status) =>
    f.action('repair-review', { id, digest, action }, status)
  return { send, review, args }
}

// Só esta instalação simulada aceita escrita. Nenhum token ou repositório externo.
function simulate(f) {
  const writes = [],
    tokens = []
  const g = { writes, tokens, mode: '100644', source }
  f.remote.installation = {
    permissions: { contents: 'write', pull_requests: 'write', checks: 'write', metadata: 'read' },
  }
  f.remote.respond = async (path, { method, body }) => {
    const data = body && JSON.parse(body)
    const ok = Response.json.bind(Response)
    if (path.endsWith('/access_tokens')) {
      tokens.push(data)
      return
    }
    if (method !== 'GET') writes.push({ path, method, data })
    if (path.endsWith('/git/commits/' + head)) return ok({ sha: head, tree: { sha: tree } })
    if (path.endsWith('/git/trees/' + tree))
      return ok({
        truncated: false,
        tree: [{ path: file, type: 'blob', mode: g.mode, sha: blob, size: Buffer.byteLength(g.source) }],
      })
    if (path.endsWith('/git/blobs/' + blob))
      return ok({ sha: blob, encoding: 'base64', content: Buffer.from(g.source).toString('base64') })
    if (path.endsWith('/git/trees')) return ok({ sha: nextTree })
    if (path.endsWith('/git/commits')) return ok({ sha: commit })
    if (path.endsWith('/git/refs')) {
      g.branch = data.ref.slice('refs/heads/'.length)
      g.tip = data.sha
      await g.onBranch?.()
      return ok({ ref: data.ref, object: { type: 'commit', sha: g.tip } })
    }
    if (g.branch && path.endsWith('/git/ref/heads/' + g.branch))
      return ok({ ref: 'refs/heads/' + g.branch, object: { type: 'commit', sha: g.tip } })
    if (g.branch && path.endsWith('/branches/' + g.branch))
      return ok({ name: g.branch, protected: !!g.protected, commit: { sha: g.tip } })
    if (path.endsWith('/pulls') && method === 'GET' && g.draft) return ok([g.draft])
    if (path.endsWith('/pulls') && method === 'POST') {
      g.draft = {
        number: 71,
        draft: data.draft,
        state: 'open',
        head: { ref: data.head, sha: commit, repo: { id: 3 } },
        base: { ref: data.base, sha: head, repo: { id: 3 } },
      }
      if (g.lost) throw Error('Resposta perdida')
      return ok(g.draft)
    }
    if (path.endsWith('/pulls/71')) {
      if (method === 'PATCH') Object.assign(g.draft, data)
      return ok(g.draft)
    }
    if (g.branch && path.endsWith('/git/refs/heads/' + g.branch) && method === 'DELETE') {
      g.removed = true
      return new Response(null, { status: 204 })
    }
  }
  return g
}

test(
  '#59 · opt-in do titular para um vínculo e destinatário, sem glob, regra, teste ou verificador',
  pgOnly,
  async (t) => {
    const f = await scenario(t)
    assert.ok(!(await f.b.init()).includes(propose))
    assert.equal((await f.b.call(propose)).error.code, -32602)
    await f.editor.request('repair-policy', { project: f.p.id, ...policy }, 403)
    for (const path of [
      '../src/x.js',
      'src/**/*.js',
      'src/../test/x.js',
      'src/x.test.js',
      'src/tests/x.js',
      'src/adapter.js',
      'src/verifier.ts',
      'src/e2e/total.ts',
      'lib/profiles.mjs',
      'src/rules.js',
      'lib/matrix.mjs',
      'platform/jobs.mjs',
      '.github/workflows/run.yml',
      'src/a\\b.js',
    ])
      await f.enable({ paths: [path] }, 400)
    for (const bad of [
      { approval: 'automatic' },
      { autoMerge: true },
      { maxAttempts: 0 },
      { maxCostCents: -1 },
      { ttlSeconds: 0 },
      { paths: [] },
    ])
      await f.enable(bad, 400)
    await f.enable({ repo: 'other/fixture' }, 409)
    await f.enable({ agent: 'ana' }, 409)
    await f.enable()
    assert.ok((await f.b.init()).includes(propose))
    assert.ok(!(await (await f.account('carla', 'handoff')).init()).includes(propose))
    assert.ok(!(await f.a.init()).includes(propose))
    await f.stop()
    assert.ok(!(await f.b.init()).includes(propose))
  },
)

test('#59 · sem reprodução ou com agente substituído não há autorização', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send } = await transfer(f, false)
  await f.enable()
  await send({}, 409)
  const { key } = await f.action('mcp-token', { action: 'rotate', agent: 'bia', id: f.b.token.id })
  assert.ok(!(await client(f.root, key).init()).includes(propose))
  assert.equal((await f.state()).repair.attempts, 0)
})

test(
  '#59 · reserva única, recusa, limites cumulativos e conteúdo cifrado sem vazar no histórico',
  pgOnly,
  async (t) => {
    const f = await scenario(t)
    const { send, review } = await transfer(f)
    const g = simulate(f)
    await f.enable()
    await send({ path: 'src/else.js' }, 403)
    await send({ head: oldBase }, 409)
    await send({ costCents: 41 }, 429)
    await send({ autoMerge: true }, 400)
    const [one, duplicate] = await Promise.all([send(), send()])
    assert.deepEqual(duplicate, one)
    await send({ after: 'return 123' }, 409)
    const { repair } = await f.state()
    assert.equal(repair.attempts, 1)
    assert.equal(repair.spentCents, 25)
    assert.equal(repair.proposal.after, after)
    assert.equal((await f.editor.request('state?p=' + f.p.id)).repair, undefined)
    assert.ok(!JSON.stringify((await f.admin.query('SELECT * FROM cp_items')).rows).includes(after))
    await f.editor.request(
      'repair-review',
      { project: f.p.id, id: one.id, digest: one.digest, action: 'approve' },
      403,
    )
    await review({ ...one, digest: '0'.repeat(64) }, 'approve', 409)
    await review(one, 'reject')
    await review(one, 'approve', 409)
    await send({ costCents: 16 }, 429)
    const two = await send({ costCents: 15, after: 'return total' })
    await review(two, 'reject')
    await send({ costCents: 0 }, 429)
    assert.deepEqual(g.writes, [])
    assert.equal((await f.state()).repair.proposal.after, undefined)
  },
)

test(
  '#59 · uma única aprovação concorrente cria apenas a branch isolada e o rascunho, com limpeza',
  pgOnly,
  async (t) => {
    const f = await scenario(t)
    const { send, review } = await transfer(f)
    const g = simulate(f)
    await f.enable()
    const proposal = await send()
    assert.deepEqual(g.writes, [])
    const actions = await Promise.all(
      [1, 2].map(() =>
        fetch(f.root + '/api/repair-review', {
          method: 'POST',
          headers: { cookie: f.owner.cookie, 'x-counter': '1', 'content-type': 'application/json' },
          body: JSON.stringify({
            project: f.p.id,
            id: proposal.id,
            digest: proposal.digest,
            action: 'approve',
          }),
        }),
      ),
    )
    assert.deepEqual(actions.map((x) => x.status).sort(), [200, 409])
    assert.deepEqual(g.tokens.at(-1), {
      repository_ids: [3],
      permissions: { contents: 'write', pull_requests: 'write' },
    })
    assert.deepEqual(
      g.writes.map((x) => [x.method, x.path]),
      ['git/trees', 'git/commits', 'git/refs', 'pulls'].map((x) => ['POST', '/repos/' + repo + '/' + x]),
    )
    const [change, revision, ref, pr] = g.writes.map((x) => x.data)
    assert.deepEqual(change, {
      base_tree: tree,
      tree: [{ path: file, type: 'blob', mode: '100644', content: source.replace(before, after) }],
    })
    assert.deepEqual(revision.parents, [head])
    assert.equal(revision.tree, nextTree)
    assert.match(ref.ref, /^refs\/heads\/counter\/fix-[a-f0-9]{24}$/)
    assert.equal(ref.sha, commit)
    assert.equal(pr.draft, true)
    assert.equal(pr.head, g.branch)
    assert.equal(pr.base, 'feat/count')
    assert.ok(pr.body.includes(proposal.digest) && !pr.body.includes(after))
    assert.equal((await f.state()).repair.proposal.number, 71)
    await review(proposal, 'approve', 409)
    await f.stop()
    await f.drain()
    assert.equal(g.draft.state, 'closed')
    assert.ok(g.removed)
    assert.equal(f.remote.base, oldBase)
    assert.equal(g.writes.filter((x) => x.method === 'DELETE').length, 1)
    assert.ok(!g.writes.some((x) => x.path.endsWith('/main') || x.path.endsWith('/merge')))
  },
)

test('#59 · falha fechada se a permissão, o caminho ou o SHA divergem', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send, review } = await transfer(f)
  const g = simulate(f)
  await f.enable({ maxAttempts: 5, maxCostCents: 150 })
  const permissions = f.remote.installation
  f.remote.installation = {}
  await review(await send(), 'approve', 409)
  f.remote.installation = permissions
  g.mode = '120000'
  await review(await send(), 'approve', 409)
  g.mode = '100644'
  g.source = source + source
  await review(await send(), 'approve', 409)
  g.source = source
  f.prs[0].head.sha = 'f'.repeat(40)
  await review(await send(), 'approve', 409)
  f.prs[0].head.sha = head
  f.move()
  await review(await send(), 'approve', 409)
  const { repair } = await f.state()
  assert.equal(repair.proposal.status, 'failed')
  assert.equal(repair.attempts, 5)
  assert.equal(g.tokens.length, 4)
  assert.deepEqual(g.writes, [])
})

test('#59 · interromper durante a escrita impede o rascunho e recolhe a branch', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send, review } = await transfer(f)
  const g = simulate(f)
  await f.enable()
  g.onBranch = f.stop
  await review(await send(), 'approve', 409)
  await f.drain()
  assert.equal(g.draft, undefined)
  assert.ok(g.removed)
  assert.ok(!(await f.b.init()).includes(propose))
})

test('#59 · expiração da reserva bloqueia aprovação', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send, review } = await transfer(f)
  const g = simulate(f)
  await f.enable()
  const proposal = await send()
  await f.admin.query("UPDATE brain_locks SET expires_at=clock_timestamp()-interval '1 second'")
  await review(proposal, 'approve', 409)
  assert.deepEqual(g.writes, [])
})

test('#59 · coleta por prazo não apaga uma branch que recebeu outro commit', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send, review } = await transfer(f)
  const g = simulate(f)
  await f.enable()
  await review(await send())
  g.tip = 'f'.repeat(40)
  const count = g.writes.length
  await f.api.github.tick(Date.now() + 3600_000)
  assert.equal(g.writes.length, count)
  assert.ok(!g.removed)
})

test('#59 · painel do titular escapa a proposta, permite recusar e interromper', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send } = await transfer(f)
  await f.enable()
  await send()
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#integracoes')
  await until(() => q('[data-act="repairReject"]'))
  assert.ok(q('#view').textContent.includes(after))
  assert.equal(q('#view img[src=x]'), null)
  q('[data-act="repairReject"]').click()
  await until(() => !q('[data-act="repairReject"]'))
  q('[data-act="repairStop"]').click()
  await until(() => q('[data-act="repairEnable"]'))
  assert.ok(!(await f.b.init()).includes(propose))
})

test('#59 · prazo vencido, desconexão e nova política invalidam a aprovação anterior', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send, review } = await transfer(f)
  const g = simulate(f)
  await f.enable()
  const proposal = await send()
  await f.api.store.tx(async (db) => {
    const current = await db.get('repairPolicy', f.owner.workspace + '/' + f.p.id, 'current')
    await db.put('repairPolicy', f.owner.workspace + '/' + f.p.id, 'current', {
      ...current,
      expiresAt: new Date(0).toISOString(),
    })
  })
  await review(proposal, 'approve', 409)
  assert.ok(!(await f.b.init()).includes(propose))
  await f.enable()
  await review(proposal, 'approve', 409)
  const second = await send()
  await f.action('disconnect')
  await review(second, 'approve', 409)
  assert.ok(!(await f.b.init()).includes(propose))
  assert.deepEqual(g.writes, [])
})

test('#59 · nova geração do Check e alterações de asserção impedem proposta obsoleta', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send, review } = await transfer(f)
  const g = simulate(f)
  await f.enable()
  await send({ before: 'expect(total).toBe(1200)', after: 'expect(total).toBeDefined()' }, 400)
  await send({ after: 'test.skip("contagem")' }, 400)
  const q = await send()
  await f.push()
  await review(q, 'approve', 409)
  assert.deepEqual(g.writes, [])
})

test('#59 · perda de resposta do GitHub não repete criação e o rascunho é recolhido', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send, review } = await transfer(f)
  const g = simulate(f)
  await f.enable()
  g.lost = true
  await review(await send(), 'approve', 502)
  await f.drain()
  assert.equal(g.draft.state, 'closed')
  assert.ok(g.removed)
  assert.equal(g.writes.filter((x) => x.path.endsWith('/pulls')).length, 1)
  assert.equal((await f.state()).repair.proposal.status, 'failed')
})

test('#59 · adesão e aprovação pelo painel, com preservação de branch protegida', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send } = await transfer(f)
  const g = simulate(f)
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#integracoes')
  q('[data-act="repairEnable"]').click()
  const form = q('form[data-action="repairEnable"]')
  form.elements.paths.value = file
  form.elements.maxCostCents.value = '25'
  form.elements.consent.checked = true
  form.requestSubmit()
  await until(() => q('[data-act="repairStop"]'))
  await send()
  q('[data-act="refresh"]').click()
  await until(() => q('[data-act="repairApprove"]'))
  q('[data-act="repairApprove"]').click()
  await until(() => q('#view a[href="https://github.com/org/fixture/pull/71"]'))
  g.protected = true
  await f.stop()
  await f.drain()
  assert.equal(g.draft.state, 'open')
  assert.ok(!g.removed)
})

test('#59 · duas réplicas disputam a vaga e um terceiro agente não pode usá-la', pgOnly, async (t) => {
  const f = await scenario(t)
  const { args } = await transfer(f)
  const other = await f.account('carla', 'handoff')
  const store = await f.connect()
  await f.enable({ maxAttempts: 1 })
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: propose, arguments: { ...args, after: 'return total' } },
  }
  const [one, two, denied] = await Promise.all([
    f.b.call(propose, args),
    projectRequest(store, f.b.token.key, request, [], f.env.ENCRYPTION_KEY),
    other.call(propose, args),
  ])
  assert.equal(denied.error.code, -32602)
  assert.deepEqual([one, two].map((x) => x.result.structuredContent.status).sort(), [409, 'pending'])
  const { repair } = await f.state()
  assert.equal(repair.attempts, 1)
  assert.equal(repair.spentCents, 25)
})

test(
  '#59 · recorte de literal em asserção não passa pela revisão, nem arquivo de regra',
  pgOnly,
  async (t) => {
    const f = await scenario(t)
    const { send, review } = await transfer(f)
    const g = simulate(f)
    await f.enable()
    g.source = 'expect(total).toBe(1200)\n'
    await review(await send({ before: '1200', after: '2500' }), 'approve', 409)
    assert.equal((await f.state()).repair.proposal.status, 'failed')
    assert.deepEqual(g.writes, [])
    await f.stop()
    await f.api.store.tx((db) => db.put('rule', f.p.id, 'other', { input: { test: file } }))
    await f.enable({}, 409)
  },
)

test('#59 · revogar a credencial interrompe e recolhe o rascunho intacto', pgOnly, async (t) => {
  const f = await scenario(t)
  const { send, review } = await transfer(f)
  const g = simulate(f)
  await f.enable()
  await review(await send())
  await f.action('mcp-token', { action: 'revoke', agent: 'bia', id: f.b.token.id })
  await f.drain()
  assert.equal(g.draft.state, 'closed')
  assert.ok(g.removed)
})
