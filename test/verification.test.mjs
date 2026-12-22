import test from 'node:test'
import assert from 'node:assert/strict'
import {
  scenario,
  transfer,
  simulate,
  head,
  nextTree,
  commit,
  file,
  source,
  before,
  after,
} from './repair-fixture.mjs'
import { oldBase } from './checks-fixture.mjs'
import { pgOnly } from './postgres.mjs'
import { rule } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { contractOf } from '../platform/evidence.mjs'
import { hash } from '../platform/common.mjs'

const image = 'sha256:' + 'a'.repeat(64)
const adapter = 'd'.repeat(64)
const name = 'Counter / Verificação independente'
const privateValue = 'VIZINHA_NAO_PUBLICAR'
const other = '2'.repeat(40)

async function prepare(t) {
  const f = await scenario(t)
  const neighbor = await f.action('rule', {
    ...rule,
    name: privateValue,
    expected: 41,
    input: { private: privateValue },
  })
  await f.action('decide', { ruleId: neighbor.id, status: 'approved' })
  const { send, review, args } = await transfer(f)
  const g = simulate(f)
  await f.enable()
  const q = await send()
  await review(q)
  // O autor já devolveu a tarefa. A prova precisa sobreviver sem a credencial dele.
  await f.b.tool('release_case_v1', { uri: args.uri })
  const respond = f.remote.respond
  g.files = [{ filename: file, status: 'modified' }]
  g.parent = head
  f.remote.respond = async (path, opts) => {
    if (path.endsWith('/git/commits/' + commit))
      return Response.json({ sha: commit, tree: { sha: nextTree }, parents: [{ sha: g.parent }] })
    if (path.endsWith('/pulls/71/files')) return Response.json(g.files)
    return respond(path, opts)
  }
  g.draft.changed_files = 1
  const profile = { image, adapter }
  const issue = (overrides, status) => f.action('verifier-key', { ...profile, ...overrides }, status)
  const start = (overrides, status) =>
    f.action('repair-verify', { id: q.id, digest: q.digest, ...overrides }, status)
  const request = (key, route, body, status) =>
    f.owner.request('verifier/' + route, body, status, { authorization: 'Bearer ' + key })
  const view = async () => (await f.state()).repair.proposal.verification
  async function run() {
    const { key } = await issue()
    await start()
    const claim = (body, status) => request(key, 'claim', { protocol: 1, ...profile, ...body }, status)
    const job = await claim()
    const result = packet(job)
    const finish = (changes, status) => request(key, 'complete', { ...result, ...changes }, status)
    return { job, key, result, claim, finish }
  }
  return { ...f, g, q, issue, start, request, view, run, neighbor }
}

function packet(job) {
  const target = job.rules.find((r) => r.id === job.ruleId)
  function matrix(rule, heads, broken = false) {
    return {
      format: 'counter/1',
      rule: rule.name,
      unit: rule.unit,
      expected: rule.expected,
      adapter,
      repeat: job.repeat,
      ruleId: rule.id,
      contractId: contractOf(rule),
      commits: [job.base, ...heads],
      branches: heads.map((_, i) => 'B' + i),
      parents: heads.map((h) => (h === commit ? head : oldBase)),
      rows: Array.from({ length: 2 ** heads.length }, (_, mask) => ({
        mask,
        value: broken && mask === 1 ? 2500 : rule.expected,
      })),
    }
  }
  return {
    id: job.id,
    lease: job.lease,
    revision: job.revision,
    image,
    adapter,
    reports: [
      matrix(target, [head], true),
      matrix(target, [commit]),
      ...job.rules.map((rule) => matrix(rule, [commit, other])),
    ],
  }
}

test(
  '#60 · sem verificador não há aprovação, só o titular define as credenciais e a imagem',
  pgOnly,
  async (t) => {
    const f = await prepare(t)
    assert.equal((await f.view())?.status, 'review')
    await f.start({}, 409)
    await f.editor.request('verifier-key', { project: f.p.id, image, adapter }, 403)
    await f.issue({ image: 'node:latest' }, 400)
    const { key } = await f.issue()
    assert.match(key, /^cpv_[A-Za-z0-9_-]{43}$/)
    for (const token of [f.key, f.b.token.key, f.a.token.key])
      await f.request(token, 'claim', { protocol: 1, image, adapter }, 401)
    await f.owner.request('runner/claim', {}, 401, { authorization: 'Bearer ' + key })
    await f.editor.request('repair-verify', { project: f.p.id, ...f.q }, 403)
    await f.start({ head: other }, 400)
    await f.start({ digest: 'a'.repeat(64) }, 409)
    const count = (await f.state()).usage
    const [first, again] = await Promise.all([f.start(), f.start()])
    assert.equal(first.id, again.id)
    assert.equal((await f.state()).usage, count + 1)
    assert.ok((await f.claim()).idle)
    await f.request(key, 'claim', { protocol: 1, image, adapter: '3'.repeat(64) }, 409)
    const claims = await Promise.all(
      [1, 2].map(() => f.request(key, 'claim', { protocol: 1, image, adapter })),
    )
    assert.equal(claims.filter((j) => j.id).length, 1)
    assert.equal(claims.filter((j) => j.idle).length, 1)
    assert.ok(!JSON.stringify(await f.state()).includes(key))
    assert.ok(!JSON.stringify((await f.admin.query('SELECT * FROM cp_items')).rows).includes(key))
  },
)

test(
  '#60 · a revisão exata passa só após controle negativo, mínimo corrigido e matriz exaustiva das duas regras',
  pgOnly,
  async (t) => {
    const f = await prepare(t)
    const { job, finish } = await f.run()
    assert.equal(job.base, oldBase)
    assert.deepEqual(
      job.heads.map((h) => h.sha),
      [head, other],
    )
    assert.deepEqual(
      [job.commit, job.tree, job.target, job.minimum, job.path],
      [commit, nextTree, 0, 1, file],
    )
    assert.equal(job.contentHash, hash(source.replace(before, after)))
    assert.equal(job.ruleId, f.ruleId)
    assert.equal(job.rules.length, 2)
    assert.equal(job.image, image)
    assert.equal(job.adapter, adapter)
    assert.ok(!JSON.stringify(job).includes(after))
    assert.equal((await finish()).status, 'publishing')
    assert.ok((await finish()).duplicate)
    assert.notEqual((await f.view()).status, 'passed')
    await f.drain()
    const v = await f.view()
    assert.equal(v.status, 'passed')
    assert.equal(v.commit, commit)
    assert.equal(v.revision, job.revision)
    assert.equal(v.measured, 12)
    assert.equal(v.reportHashes.length, 4)
    assert.equal(v.humanReview, false)
    const created = f.checks.filter((c) => c.name === name)
    assert.equal(created.length, 1)
    assert.equal(created[0].head_sha, commit)
    const last = f.checks.at(-1)
    assert.equal(last.conclusion, 'success')
    assert.ok(last.output.summary.includes(job.revision))
    assert.ok(last.output.summary.includes(commit))
    assert.ok(!JSON.stringify([last, v]).includes(privateValue))
    assert.ok(!JSON.stringify([last, v]).includes(job.lease))
    assert.equal((await f.state()).analysis[0].status, 'open')
    assert.ok(!f.g.writes.some((x) => x.path.endsWith('/merge')))
  },
)

for (const [title, change, expected] of [
  [
    'falso conserto no mínimo',
    (r) => {
      r[1].rows[1].value = 2500
    },
    'rejected',
  ],
  [
    'regressão lateral apesar do mínimo e estado final verdes',
    (r) => {
      r.find((x) => x.rule === privateValue).rows[1].value = 7
    },
    'rejected',
  ],
  [
    'controle original não reproduz',
    (r) => {
      r[0].rows[1].value = 1200
    },
    'review',
  ],
  [
    'amostragem omite um vizinho',
    (r) => {
      r[2].rows[2] = { mask: 2, value: null, error: 'not_selected' }
    },
    'review',
  ],
  ['regra vizinha ausente', (r) => r.pop(), 'review'],
  [
    'contrato adulterado',
    (r) => {
      r[2].expected = 999
      r[2].rows.forEach((x) => (x.value = 999))
    },
    'review',
  ],
  [
    'SHA do candidato trocado',
    (r) => {
      r[1].commits[1] = other
    },
    'review',
  ],
]) {
  test('#60 · ' + title, pgOnly, async (t) => {
    const f = await prepare(t)
    const { result, finish } = await f.run()
    change(result.reports)
    await finish()
    await f.drain()
    const v = await f.view()
    assert.equal(v.status, expected)
    assert.ok(v.humanReview)
    assert.equal(f.checks.at(-1).conclusion, expected === 'rejected' ? 'failure' : 'action_required')
    assert.ok(!f.checks.some((c) => c.conclusion === 'success'))
  })
}

test(
  '#60 · reserva e ambiente são vinculados à medição, e a revogação impede a entrega',
  pgOnly,
  async (t) => {
    const f = await prepare(t)
    const { job, key, finish } = await f.run()
    for (const bad of [
      { image: 'sha256:' + 'f'.repeat(64) },
      { adapter: '7'.repeat(64) },
      { revision: 'e'.repeat(64) },
      { lease: 'bad' },
    ])
      await finish(bad, 409)
    await f.request(f.key, 'complete', packet(job), 401)
    await f.action('verifier-key', { revoke: true })
    await f.request(key, 'complete', packet(job), 401)
    assert.equal((await f.view()).status, 'review')
  },
)

for (const [title, change] of [
  [
    'alteração de teste no diff',
    (f) => f.g.files.push({ filename: 'test/hidden.test.js', status: 'modified' }),
  ],
  [
    'pai divergente',
    (f) => {
      f.g.parent = other
    },
  ],
  [
    'ponta do participante avançou',
    (f) => {
      f.prs[1].head.sha = 'f'.repeat(40)
    },
  ],
  [
    'HEAD mudou antes de publicar',
    (f) => {
      f.g.tip = other
    },
  ],
  [
    'HEAD mudou durante o sucesso',
    (f) => {
      f.remote.duringSuccess = () => {
        f.g.tip = other
      }
    },
  ],
]) {
  test('#60 · ' + title, pgOnly, async (t) => {
    const f = await prepare(t)
    const { finish } = await f.run()
    await finish()
    change(f)
    await f.drain()
    assert.equal((await f.view()).status, 'review')
    assert.equal(f.checks.at(-1).conclusion, 'action_required')
  })
}

test('#60 · mudança de regra e interrupção invalidam o trabalho reservado', pgOnly, async (t) => {
  const f = await prepare(t)
  const { finish } = await f.run()
  await f.action('decide', { ruleId: f.neighbor.id, status: 'archived' })
  await finish({}, 409)
  assert.equal((await f.view()).status, 'review')
  await f.stop()
  await finish({}, 409)
})

test('#60 · painel mostra SHA, custo e necessidade de revisão antes de agendar', pgOnly, async (t) => {
  const f = await prepare(t)
  await f.issue()
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#integracoes')
  const button = q('[data-act="verifyRepair"]')
  assert.ok(button)
  assert.ok(q('#view').textContent.includes(commit))
  assert.match(q('#view').textContent, /revisão humana/i)
  button.click()
  await until(() => !q('[data-act="verifyRepair"]'))
  assert.equal((await f.view()).status, 'waiting')
})

test(
  '#60 · push posterior retira o sucesso e mantém recibo histórico sem código ou valores',
  pgOnly,
  async (t) => {
    const f = await prepare(t)
    const { job, finish } = await f.run()
    await finish()
    await f.drain()
    assert.equal((await f.view()).status, 'passed')
    await f.push('f'.repeat(40), commit, 'refs/heads/' + f.g.branch)
    await f.drain()
    assert.equal(f.checks.at(-1).conclusion, 'action_required')
    assert.equal((await f.view()).status, 'review')
    await f.stop()
    const { history } = (await f.state()).repair
    assert.equal(history[0].commit, commit)
    assert.equal(history[0].revision, job.revision)
    assert.equal(history[0].status, 'review')
    assert.equal(history[0].reportHashes.length, 4)
    for (const secret of [privateValue, after, job.lease, '"value":', '"input"']) {
      assert.ok(!JSON.stringify(history).includes(secret))
    }
    assert.equal((await f.editor.request('state?p=' + f.p.id)).repair, undefined)
  },
)

test('#60 · resposta perdida depois do sucesso não deixa aprovação publicada', pgOnly, async (t) => {
  const f = await prepare(t)
  const { finish } = await f.run()
  f.remote.duringSuccess = () => {
    throw Error('Resposta perdida')
  }
  await finish()
  await f.drain()
  assert.equal((await f.view()).status, 'review')
  assert.equal(f.checks.at(-1).conclusion, 'action_required')
})

test('#60 · mínimo não contíguo conserva a ordem de A+C e mede os cinco participantes', async () => {
  const { verificationGroups } = await import('../lib/coverage.mjs')
  const heads = ['A', 'B', 'C', 'D', 'E'].map((sha) => ({ sha }))
  const rules = [{ id: 1 }, { id: 2 }]
  const groups = verificationGroups({ heads, minimum: 5, target: 2, rules, ruleId: 2, commit: 'fix' })
  assert.deepEqual(
    groups.map((g) => g.heads.map((h) => h.sha)),
    [
      ['A', 'C'],
      ['A', 'fix'],
      ['A', 'B', 'fix', 'D', 'E'],
    ],
  )
  assert.deepEqual(
    groups.map((g) => g.rules.map((r) => r.id)),
    [[2], [2], [1, 2]],
  )
  assert.throws(() => verificationGroups({ heads, minimum: 5, target: 1, rules, ruleId: 2, commit: 'fix' }))
})
