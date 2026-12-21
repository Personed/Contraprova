import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRepo } from '../example/build.mjs'
import { git, scanBatch } from '../lib/runner.mjs'
import { analyze } from '../lib/matrix.mjs'
import { contractOf, eligibility } from '../platform/evidence.mjs'
import { hash } from '../platform/common.mjs'
import { reportOf } from '../platform/projects.mjs'
import { measureJob } from '../worker.mjs'
import { site, rule, sample } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { mcpSite, client } from './mcp-client.mjs'
import { pgOnly } from './postgres.mjs'

const contract = {
  version: 2,
  type: 'json',
  paths: [{ path: '/items/0/a~1b~0', tolerance: 0.1 }, { path: '/ok' }],
}
const result = (n) => ({ items: [{ 'a/b~': n }], ok: false })
const definition = { ...rule, input: { b: 1, a: { z: 2, c: 3 } }, expected: result(1), contract }
const revision = contractOf(definition)
const report = (observed = result(1.1)) => ({
  format: 'counter/2',
  rule: rule.name,
  unit: rule.unit,
  expected: definition.expected,
  contract,
  ruleRevision: revision,
  branches: ['stream'],
  rows: [
    { mask: 0, value: result(1) },
    { mask: 1, value: observed },
  ],
})

test('#40 · preserva as duas leituras legadas e a identidade, sem aceitar downgrade', () => {
  assert.equal(contractOf(rule), hash(JSON.stringify([rule.name, rule.input, rule.unit, rule.expected])))
  for (const format of ['contraprova/1', 'counter/1']) {
    assert.deepEqual(reportOf({ ...sample(), format }), sample())
    assert.throws(() => reportOf({ ...sample(false), format, contract }))
    assert.throws(() => reportOf({ ...sample(false), format, ruleRevision: revision }))
  }
  assert.equal(contractOf({ ...definition, input: { a: { c: 3, z: 2 }, b: 1 } }), revision)
  for (const change of [
    { input: {} },
    { unit: 'ms' },
    { expected: result(2) },
    { contract: { ...contract, paths: [{ path: '/ok' }] } },
    { contract: { ...contract, paths: [{ path: '/items/0/a~1b~0', tolerance: 0.2 }, { path: '/ok' }] } },
  ])
    assert.notEqual(contractOf({ ...definition, ...change }), revision)
})

test('#40 · round-trip com caminhos, tolerância decimal inclusiva e igualdade estrutural', () => {
  const r = report({ ok: false, other: 5, items: [{ 'a/b~': 1.1 }] })
  assert.deepEqual(reportOf(JSON.parse(JSON.stringify(r))), r)
  assert.equal(analyze(r).rollout.passed, 1)
  assert.deepEqual(analyze(report(result(1.1000001))).minimal, [1])
  assert.deepEqual(analyze(report({ ...result(1), ok: true })).failed, [1])
  const exact = { ...report({ ok: false, items: result(1).items }), contract: { version: 2, type: 'json' } }
  assert.equal(analyze(exact).status, 'passed')
  assert.equal(analyze({ ...exact, rows: r.rows }).status, 'failed')
  for (const invalid of [null, {}, { ok: false, items: [{}] }, result(null), result('1')])
    assert.throws(() => reportOf(report(invalid)))
  for (const invalid of [
    { version: 3 },
    { type: 'float' },
    { paths: [] },
    { paths: [{ path: '/toString' }] },
    { paths: [{ path: '/ok', tolerance: 0 }] },
    { paths: [{ path: '/items/0/a~1b~0', tolerance: -1 }] },
    { paths: [{ path: '/ok' }, { path: '/ok' }] },
    { ignored: true },
  ])
    assert.throws(() => reportOf({ ...r, contract: { ...contract, ...invalid } }))
})

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'counter-contract-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  createRepo(repo)
  return { repo, adapter: join(home, 'adapter.mjs') }
}

test('#40 · executor distingue versão, identidade, nulo, truncamento, erro e repetição instável', (t) => {
  const { repo } = fixture(t)
  const envelope = (v) => JSON.stringify({ version: 2, ruleRevision: revision, value: result(1), ...v })
  let i = 0
  const cases = [
    [() => envelope({ version: 3 }), 'unsupported_version'],
    [() => envelope({ ruleRevision: 'd'.repeat(64) }), 'contract_mismatch'],
    [() => envelope({ value: null }), 'missing_value'],
    [() => envelope({ value: {} }), 'missing_value'],
    [() => envelope({}).slice(0, -1), 'invalid_output'],
    [() => envelope({ value: { ...result(1), x: 'x'.repeat(1025) } }), 'output_limit'],
    [() => envelope({ error: 'timeout', value: undefined }), 'timeout'],
    [() => envelope({ error: 'timeout' }), 'invalid_output'],
    [() => envelope({ value: result(i++ % 2 ? 1 : 1.01) }), 'unstable'],
    [() => envelope({ value: i++ % 2 ? result(1) : { ok: false, items: result(1).items } }), undefined],
  ]
  const reports = scanBatch({
    repo,
    base: 'main',
    branches: ['stream'],
    repeat: 2,
    rules: cases.map(([measure]) => ({ ...definition, rule: rule.name, ruleRevision: revision, measure })),
  })
  for (const [index, r] of reports.entries()) {
    const reason = cases[index][1]
    assert.equal(r.rows[0].error, reason)
    assert.equal(analyze(reportOf(r)).status, reason ? 'unknown-base' : 'passed')
  }
})

test('#40 · a API reserva para executor compatível e só aceita a revisão aprovada de ponta a ponta', async (t) => {
  const { action, owner, state, root, p } = await site(t)
  const { repo, adapter } = fixture(t)
  const created = await action('rule', { ...definition, ruleRevision: 'f'.repeat(64) })
  assert.equal(created.ruleRevision, revision)
  const ruleId = created.id
  await action('decide', { ruleId, status: 'approved' })
  await action('import', { report: report() }, 409)
  await action('import', { ruleId, report: { ...report(), ruleRevision: 'a'.repeat(64) } }, 409)
  await action('import', { ruleId, report: { ...report(), contract: { version: 2, type: 'json' } } }, 409)
  const { key } = await action('key')
  const worker = (operation, data, status) =>
    owner.request('runner/' + operation, data, status, { authorization: 'Bearer ' + key })
  await action('job', {
    base: git(repo, 'rev-parse', 'main'),
    heads: [{ sha: git(repo, 'rev-parse', 'stream') }],
  })
  assert.equal((await worker('claim', { protocol: 1 })).incompatible, true)
  const job = await worker('claim', { protocol: 1, contracts: [2] })
  assert.equal(job.rules[0].ruleRevision, revision)
  writeFileSync(
    adapter,
    `import {readFileSync} from 'node:fs'
    const {version, ruleRevision, input, ...rest} = JSON.parse(readFileSync(0))
    if(version !== 2 || input.a.z !== 2 || Object.keys(rest).length) process.exit(1)
    console.log(JSON.stringify({version,ruleRevision,value:{...(${JSON.stringify(result(1.1))}),text:'<img src=x>'}}))`,
  )
  const reports = measureJob(job, { CP_REPO: repo, CP_ADAPTER: adapter, CP_MODE: 'local-trusted' })
  const { id, lease } = job
  await worker('complete', { id, lease, reports: [{ ...reports[0], ruleRevision: 'c'.repeat(64) }] }, 409)
  assert.equal((await worker('complete', { id, lease, reports })).status, 'passed')
  const run = (await state()).runs.find((r) => r.job === id)
  assert.equal(run.scope.contract, revision)
  const { q } = await openPanel(t, root, owner, root + '/#execucoes/' + p.id + '/' + run.id)
  await until(() => q('.review-context')?.textContent.includes(revision))
  assert.ok(q('#dialog').textContent.includes('<img src=x>'))
  assert.equal(q('#dialog img[src=x]'), null)
  assert.doesNotMatch(q('#dialog').textContent, /NaN/)
})

test('#40 · booleano falso é valor e uma prova ausente ou incompatível não resolve um caso', async (t) => {
  const { action, state } = await site(t)
  const b = await action('rule', { ...rule, expected: false, contract: { version: 2, type: 'boolean' } })
  const ruleId = b.id
  await action('decide', { ruleId, status: 'approved' })
  const upload = (value) =>
    action('import', {
      ruleId,
      report: {
        ...report(),
        expected: false,
        contract: b.contract,
        ruleRevision: b.ruleRevision,
        rows: [
          { mask: 0, value: false },
          { mask: 1, value },
        ],
      },
    })
  await upload(true)
  const issue = (await state()).analysis[0]
  const proof = await upload(false)
  const approved = { ...b, status: 'approved' }
  assert.equal(eligibility(issue, proof, approved), null)
  assert.equal(eligibility(issue, proof, null), 'rule_mismatch')
  assert.equal(
    eligibility(issue, { ...proof, report: { ...proof.report, ruleRevision: null } }, approved),
    'rule_mismatch',
  )
  assert.equal(eligibility(issue, proof, { ...approved, input: {} }), 'rule_mismatch')
  await action('regression', { action: 'resolve', issueId: issue.id, runId: proof.id })
})

test('#40 · MCP clássico e contexto do Brain exibem o mesmo contrato aprovado', pgOnly, async (t) => {
  const { root, create, action } = await mcpSite(t)
  const { id: ruleId } = await action('rule', definition)
  await action('decide', { ruleId, status: 'approved' })
  for (const [method, key] of [
    ['consultar_projeto', (await action('mcpkey')).key],
    ['get_project_context', (await create('leitora', 'read')).key],
  ]) {
    const m = client(root, key)
    await m.init()
    const [returned] = (await m.tool(method)).rules
    assert.deepEqual(returned.contract, contract)
    assert.equal(returned.ruleRevision, revision)
  }
})

test('#40 · limites e inteiro v2 distinguem zero, valor ausente e tipos incompatíveis', async (t) => {
  const { action } = await site(t)
  const integer = { version: 2, type: 'integer' }
  for (const bad of [
    { contract: null },
    { contract: { ...integer, version: 99 } },
    { contract: integer, expected: null },
    { contract: integer, expected: false },
    { contract: integer, expected: 1.5 },
    { contract: integer, expected: Number.MAX_SAFE_INTEGER + 1 },
    { contract: { version: 2, type: 'json' }, expected: { x: 'ç'.repeat(513) } },
    { contract: { version: 2, type: 'json' }, expected: Array.from({ length: 17 }).reduce((v) => [v], 0) },
  ])
    await action('rule', { ...rule, ...bad }, 422)
  const draft = await action('rule', { ...rule, contract: integer, expected: 0 })
  await action('decide', { ruleId: draft.id, status: 'approved' })
  const r = {
    ...report(),
    contract: integer,
    ruleRevision: draft.ruleRevision,
    expected: 0,
    rows: [
      { mask: 0, value: 0 },
      { mask: 1, value: null, error: 'missing_value' },
    ],
  }
  const pending = await action('import', { ruleId: draft.id, report: r })
  assert.equal(pending.summary.status, 'incomplete')
  await action('import', { ruleId: draft.id, report: { ...sample(false), expected: 0 } }, 409)
  await action('import', { ruleId: draft.id, report: { ...r, ruleRevision: undefined } }, 422)
  assert.deepEqual(reportOf(r), r)
})

test('#40 · painel cria regra JSON, mostra a revisão e conserva os caminhos na nova versão', async (t) => {
  const { owner, root, state, action } = await site(t)
  const { w, q } = await openPanel(t, root, owner, root + '/#regras')
  q('[data-act="rule"]').click()
  const form = q('dialog form')
  const set = (name, v) => {
    const field = form.elements.namedItem(name)
    field.value = v
    field.dispatchEvent(new w.Event('input', { bubbles: true }))
  }
  set('name', rule.name)
  set('input', JSON.stringify(definition.input))
  set('measurementType', 'json')
  set('paths', JSON.stringify(contract.paths))
  assert.equal(form.checkValidity(), false)
  set('expected', JSON.stringify(definition.expected))
  assert.ok(form.checkValidity())
  form.requestSubmit()
  await until(() => q('#rule-detail')?.textContent.includes(revision))
  const [created] = (await state()).rules
  assert.deepEqual(created.contract, contract)
  q('#rule-detail [data-act="rule"]').click()
  assert.equal(q('dialog [name="measurementType"]').value, 'json')
  assert.deepEqual(JSON.parse(q('dialog [name="paths"]').value), contract.paths)
  await action('decide', { ruleId: created.id, status: 'approved' })
  const m = client(root, (await action('mcpkey')).key)
  await m.init()
  const [fromMcp] = (await m.tool('consultar_projeto')).rules
  assert.equal(fromMcp.ruleRevision, revision)
  assert.deepEqual(fromMcp.contract, contract)
})
