import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { git } from '../lib/runner.mjs'
import { measureJob } from '../worker.mjs'
import { tools } from '../platform/mcp-tools.mjs'
import { rule } from './helpers.mjs'
import { pgOnly } from './postgres.mjs'
import { lease, failAudit } from './brain-helpers.mjs'
import { client, mcpSite } from './mcp-client.mjs'

const transfer = 'transfer_case_v1'
const reproduce = 'reproduce_case_v1'
const release = 'release_case_v1'
const sha = (letter) => letter.repeat(40)
const secret = 'DADO_INTERNO_NAO_TRANSFERIR'
const list = async (agent) => (await agent.rpc('resources/list', {})).result.resources
async function read(agent, uri) {
  const { result } = await agent.rpc('resources/read', { uri })
  assert.equal(result.contents.length, 1)
  const [resource] = result.contents
  assert.equal(resource.uri, uri)
  assert.equal(resource.mimeType, 'application/json')
  return JSON.parse(resource.text)
}
async function denied(agent, uri) {
  const response = await agent.rpc('resources/read', { uri })
  assert.equal(response.error.code, -32002)
  assert.ok(!JSON.stringify(response).includes(uri))
  await agent.tool(reproduce, { uri }, 404)
}

test('#58 · descoberta versionada sem campo livre de instruções, credenciais ou veredito', () => {
  const schema = (name) => tools.find((t) => t.definition.name === name)?.definition.inputSchema
  assert.ok(schema(transfer))
  assert.deepEqual(Object.keys(schema(transfer).properties).sort(), [
    'generation',
    'key',
    'maxMeasurements',
    'taskId',
    'to',
    'ttlSeconds',
    'version',
  ])
  for (const name of [reproduce, release]) {
    assert.deepEqual(schema(name).required, ['uri'])
    assert.equal(schema(name).additionalProperties, false)
  }
})

function example(t) {
  const root = mkdtempSync(join(tmpdir(), 'counter-transfer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  const commit = (file) => {
    writeFileSync(join(repo, file), '1')
    git(repo, 'add', file)
    git(repo, 'commit', '-qm', 'adicionar ' + file)
    return git(repo, 'rev-parse', 'HEAD')
  }
  const base = commit('base')
  const heads = ['a', 'ruido', 'c'].map((file) => {
    git(repo, 'checkout', '-q', '--detach', base)
    return commit(file)
  })
  const adapter = join(root, 'probe.mjs')
  writeFileSync(
    adapter,
    `import { existsSync } from 'node:fs'
    console.log(existsSync('a') && existsSync('c') ? 913413 : 1200)`,
  )
  return {
    base,
    heads,
    env: { CP_MODE: 'local-trusted', CP_REPO: repo, CP_ADAPTER: adapter, CP_REPEAT: '2' },
  }
}

async function fixture(t, gitCase) {
  const f = await mcpSite(t)
  const a = client(f.root, (await f.create('ana')).key)
  const { key } = await f.action('key')
  const runner = (method, args, status = 200) =>
    f.owner.request('runner/' + method, args, status, { authorization: 'Bearer ' + key })
  const draft = await f.action('rule', { ...rule, name: secret, input: { private: secret } })
  const approved = await f.action('decide', { status: 'approved', ruleId: draft.id })
  const { base, heads } = gitCase ?? { base: sha('a'), heads: [sha('b'), sha('c'), sha('d')] }
  async function measure() {
    await f.action('job', { base, heads: heads.map((sha) => ({ sha, agent: secret })), ruleId: approved.id })
    const job = await runner('claim', { protocol: 1 })
    const reports = gitCase
      ? measureJob(job, gitCase.env)
      : [
          {
            format: 'counter/1',
            rule: secret,
            unit: rule.unit,
            branches: [secret, 'b', 'c'],
            expected: 1200,
            commits: [base, ...heads],
            repeat: 2,
            adapter: 'a'.repeat(64),
            rows: Array.from({ length: 8 }, (_, mask) => ({ mask, value: (mask & 5) === 5 ? 913413 : 1200 })),
          },
        ]
    await runner('complete', { id: job.id, lease: job.lease, reports })
    return job
  }
  const original = await measure()
  const {
    cases: [issue],
    runs: [run],
  } = await a.tool('get_project_context')
  const proof = {
    ruleId: run.ruleId,
    ruleRevision: run.ruleRevision,
    caseId: issue.id,
    caseRevision: issue.caseRevision,
    runId: run.id,
    runRevision: run.runRevision,
  }
  const d = await a.tool('register_decision', { key: 'd', text: secret, proof })
  await a.tool('create_task', { key: 'task', decisionId: d.id, title: secret })
  const task = await a.tool('claim_task', { key: 'claim', ttlSeconds: 300 })
  const args = { key: 'send', ...lease(task), to: 'bia', maxMeasurements: 8, ttlSeconds: 120 }
  const send = (overrides, status) => a.tool(transfer, { ...args, ...overrides }, status)
  const receive = async (name = 'bia', project = f.p.id) => {
    const token = await f.create(name, 'handoff', project)
    return { ...client(f.root, token.key), token }
  }
  const expire = () =>
    f.admin.query("UPDATE brain_locks SET expires_at=clock_timestamp()-interval '1 second'")
  return { ...f, a, task, issue, d, runner, key, receive, send, expire, original, args, heads, base, measure }
}

test(
  '#58 · dois agentes reproduzem A+C no Git por descoberta MCP sem histórico ou cópia de IDs',
  pgOnly,
  async (t) => {
    const gitCase = example(t)
    const f = await fixture(t, gitCase)
    const b = await f.receive()
    assert.ok((await f.a.init()).includes(transfer))
    assert.deepEqual(await b.init(), [reproduce, release])
    assert.ok((await b.rpc('initialize', {})).result.capabilities.resources)
    assert.deepEqual(await list(b), [])
    const sent = await f.send()
    assert.deepEqual(await f.send(), sent)
    assert.equal(sent.holder, 'bia')
    assert.equal(sent.generation, f.task.generation + 1)
    await f.a.tool('renew_task', { key: 'old', ...lease(f.task) }, 409)
    assert.deepEqual(await f.a.tool('claim_task', { key: 'occupied' }), { idle: true })

    // Bia parte só da própria conexão. Nada da resposta de Ana entra na chamada.
    const resources = await list(b)
    assert.equal(resources.length, 1)
    const [{ uri }] = resources
    assert.match(uri, /^counter:\/\/handoff\/v1\/[a-f0-9]{24}$/)
    const data = await read(b, uri)
    assert.equal(data.format, 'counter/handoff/1')
    assert.deepEqual(data.commits, [f.base, f.heads[0], f.heads[2]])
    assert.deepEqual(data.budget, { maxMeasurements: 8, states: 4, repeat: 2, remainingRuns: 1 })
    assert.deepEqual(data.nextSteps, [reproduce])
    assert.equal(data.expiresAt, sent.expiresAt)
    const [x, y] = await Promise.all([b.tool(reproduce, { uri }), b.tool(reproduce, { uri })])
    assert.deepEqual(x, y)
    assert.equal(x.budget.remainingRuns, 0)
    assert.equal(x.status, 'waiting')
    const queued = (await f.state()).jobs.filter((j) => j.status === 'waiting')
    assert.equal(queued.length, 1)
    assert.equal(queued[0].heads.length, 2)
    assert.equal((await f.runner('claim', { protocol: 1 })).idle, true)
    await assert.rejects(
      promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
        env: { ...process.env, ...gitCase.env, CP_REPEAT: '1', CP_KEY: f.key, CP_URL: f.root },
      }),
      (e) => e.code === 1,
    )
    const result = await read(b, uri)
    assert.equal(result.status, 'reproduced')
    assert.ok(result.nextSteps.includes(release))
    assert.deepEqual(await b.tool(reproduce, { uri }), result)
    const view = JSON.stringify([resources, data, x, result])
    for (const value of [
      secret,
      '913413',
      f.key,
      b.token.key,
      f.task.taskId,
      f.issue.id,
      f.issue.lastRun,
      f.d.id,
      f.p.id,
      f.heads[1],
    ])
      assert.ok(!view.includes(value))
    const state = await f.state()
    assert.equal(state.runs.length, 1)
    assert.equal(state.analysis[0].lastRun, f.issue.lastRun)
    assert.equal(state.jobs.length, 2)
    assert.equal((await b.tool(release, { uri })).status, 'released')
    await denied(b, uri)
    const resumed = await f.a.tool('claim_task', { key: 'resume' })
    assert.equal(resumed.taskId, f.task.taskId)
    assert.equal(resumed.checkpoint.author, 'bia')
    assert.match(resumed.checkpoint.summary, /reproduced/)
    const logs = await f.admin.query(
      "SELECT body FROM cp_items WHERE kind='activity' AND body::json->>'event'='brain.transferCase'",
    )
    assert.equal(logs.rowCount, 1)
    assert.match(logs.rows[0].body, /ana/)
    assert.match(logs.rows[0].body, /bia/)
    const checkpoints = await f.admin.query(
      'SELECT c.author,b.run_id FROM brain_checkpoints c JOIN brain_proofs b ON b.checkpoint_id=c.id ORDER BY c.revision',
    )
    assert.deepEqual(
      checkpoints.rows,
      ['ana', 'bia'].map((author) => ({ author, run_id: f.issue.lastRun })),
    )
  },
)

test(
  '#58 · um URI conhecido não concede acesso a outro agente, projeto ou credencial reemitida',
  pgOnly,
  async (t) => {
    const f = await fixture(t)
    const b = await f.receive()
    const other = await f.owner.request('project', { name: 'Outro' })
    const foreign = await f.receive('bia', other.id)
    const outsider = await f.receive('dora')
    const { uri } = await f.send()
    for (const agent of [foreign, outsider]) {
      assert.deepEqual(await list(agent), [])
      await denied(agent, uri)
      await agent.tool(release, { uri }, 404)
    }
    for (const name of ['get_project_context', 'claim_task', 'register_decision', transfer]) {
      assert.equal((await b.call(name)).error.code, -32602)
    }
    assert.equal((await b.rpc('resources/read', { uri, projectId: f.p.id })).error.code, -32602)
    const hidden = await fetch(f.root + '/api/inspect?ref=' + f.issue.lastRun, {
      headers: { authorization: 'Bearer ' + b.token.key },
    })
    assert.equal(hidden.status, 403)
    await f.action('mcp-token', { action: 'revoke', agent: 'bia', id: b.token.id })
    await b.rpc('resources/read', { uri }, 401)
    await denied(await f.receive(), uri)
    assert.equal((await f.state()).jobs.length, 1)
  },
)

test(
  '#58 · apenas o detentor pode transferir, com orçamento suficiente e confirmação atômica',
  pgOnly,
  async (t) => {
    const f = await fixture(t)
    await f.receive()
    const other = client(f.root, (await f.create('carol')).key)
    await other.tool(transfer, f.args, 403)
    await f.send({ maxMeasurements: 7 }, 409)
    await f.send({ maxMeasurements: 0 }, 400)
    await f.send({ ttlSeconds: 3601 }, 400)
    await f.send({ to: 'ana' }, 400)
    await f.send({ to: 'naoexiste' }, 404)
    await f.send({ nextSteps: [secret] }, 400)
    await failAudit(f.admin, async () => f.a.rpc('tools/call', { name: transfer, arguments: f.args }, 503))
    const [lock] = (await f.admin.query('SELECT holder,generation FROM brain_locks')).rows
    assert.deepEqual(lock, { holder: 'ana', generation: f.task.generation })
    assert.equal((await f.admin.query('SELECT id FROM brain_checkpoints')).rowCount, 0)
    const results = await Promise.all([
      f.a.call(transfer, f.args),
      f.a.call(transfer, { ...f.args, key: 'other' }),
    ])
    assert.equal(results.filter((r) => !r.result.isError).length, 1)
    assert.equal((await f.admin.query('SELECT id FROM brain_checkpoints')).rowCount, 1)
  },
)

test('#58 · vencimento invalida o recurso, a repetição, a fila e a reserva antiga', pgOnly, async (t) => {
  const f = await fixture(t)
  const b = await f.receive()
  const { uri } = await f.send({ ttlSeconds: 3600 })
  assert.ok(Date.parse((await read(b, uri)).expiresAt) <= Date.parse(f.task.expiresAt))
  await b.tool(reproduce, { uri })
  await f.expire()
  assert.deepEqual(await list(b), [])
  await denied(b, uri)
  await f.send({ ttlSeconds: 3600 }, 409)
  assert.equal((await f.runner('claim', { protocol: 1, handoff: 1 })).idle, true)
  assert.equal((await f.state()).jobs.find((j) => j.id !== f.original.id).status, 'canceled')
  const reclaimed = await f.a.tool('claim_task', { key: 'retomar' })
  assert.equal(reclaimed.checkpoint.author, 'ana')
  assert.equal(reclaimed.generation, f.task.generation + 2)
})

test(
  '#58 · uma ocorrência mais recente retira o caso em curso e bloqueia o resultado atrasado',
  pgOnly,
  async (t) => {
    const f = await fixture(t)
    const b = await f.receive()
    const { uri } = await f.send()
    await b.tool(reproduce, { uri })
    const job = await f.runner('claim', { protocol: 1, handoff: 1 })
    assert.equal(job.handoff.repeat, 2)
    await f.measure()
    await denied(b, uri)
    await f.runner('extend', { id: job.id, lease: job.lease }, 409)
    await f.runner('complete', { id: job.id, lease: job.lease, error: true }, 409)
    assert.equal((await f.state()).runs.length, 2)
  },
)

test(
  '#58 · uma resposta parcial, base divergente ou falha em outro mínimo não comprova reprodução',
  pgOnly,
  async (t) => {
    const f = await fixture(t)
    const b = await f.receive()
    for (const [i, values, verdict] of [
      [0, [1200, 1200, null, 913413], 'inconclusive'],
      [1, [913413, 1200, 1200, 913413], 'inconclusive'],
      [2, [1200, 913413, 1200, 913413], 'not_reproduced'],
      [3, [1200, 1200, 1200, 1200], 'not_reproduced'],
    ]) {
      const task = i === 0 ? f.task : await f.a.tool('claim_task', { key: 'again' + i })
      const { uri } = await f.send({ ...lease(task), key: 'send' + i })
      await b.tool(reproduce, { uri })
      await b.tool(release, { uri }, 409)
      const job = await f.runner('claim', { protocol: 1, handoff: 1 })
      const report = {
        format: 'counter/1',
        rule: secret,
        unit: rule.unit,
        expected: 1200,
        branches: ['A', 'C'],
        repeat: 2,
        adapter: 'a'.repeat(64),
        commits: [f.base, f.heads[0], f.heads[2]],
        rows: values.map((value, mask) =>
          value === null ? { mask, value, error: 'probe' } : { mask, value },
        ),
      }
      const complete = (overrides, status) =>
        f.runner(
          'complete',
          {
            id: job.id,
            lease: job.lease,
            reports: [{ ...report, ...overrides }],
          },
          status,
        )
      await complete({ repeat: 1 }, 409)
      await complete({ adapter: 'e'.repeat(64) }, 409)
      await complete({ commits: [f.base, f.heads[0], f.heads[1]] }, 409)
      await complete({})
      assert.equal((await read(b, uri)).status, verdict)
      await b.tool(release, { uri })
    }
    assert.equal((await f.state()).usage, 5)
    assert.equal((await f.state()).runs.length, 1)
  },
)

test(
  '#58 · bloqueia a transferência de evidência vencida ou incompleta e não consome a cota',
  pgOnly,
  async (t) => {
    const f = await fixture(t)
    const b = await f.receive()
    await f.api.store.tx(async (db) => {
      const run = await db.get('run', f.p.id, f.issue.lastRun)
      run.report.rows[1] = { mask: 1, value: null, error: 'probe' }
      await db.put('run', f.p.id, run.id, run)
    })
    await f.send({}, 409)
    await f.measure()
    await f.send({}, 409)
    assert.deepEqual(await list(b), [])
    assert.equal((await f.state()).usage, 2)
  },
)
