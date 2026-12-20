import test from 'node:test'
import assert from 'node:assert/strict'
import { site, rule, sample, password } from './helpers.mjs'
import { openStore, pgOptions } from '../platform/store.mjs'
import { PGlite } from '@electric-sql/pglite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRepo } from '../example/build.mjs'
import { git } from '../lib/runner.mjs'
import { work } from '../worker.mjs'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { charge } from '../platform/common.mjs'
test('Autenticação, isolamento, convite de uso único e revogação de sessões', async (t) => {
  const { owner, p, action, browser, state } = await site(t)
  const editor = browser()
  await editor.signup('editor')
  await editor.request('state?p=' + p.id, null, 404)
  const otherTeam = editor.workspace
  editor.workspace = owner.workspace
  await editor.request('state', null, 403)
  editor.workspace = otherTeam
  const { code } = await action('invite', { role: 'viewer' })
  await editor.request('join', { code })
  await editor.request('join', { code }, 410)
  editor.workspace = owner.workspace
  await editor.request('rule', { project: p.id, ...rule }, 403)
  const m = (await state()).members.find((x) => x.name === 'editor')
  await action('role', { uid: m.uid, role: 'editor' })
  await editor.request('rule', { project: p.id, ...rule })
  await editor.request('key', { project: p.id }, 403)
  await action('remove', { uid: m.uid })
  await editor.request('state', null, 403)
  const old = browser()
  old.cookie = owner.cookie
  await owner.request('password', { name: 'titular', password, next: 'novo-' + password })
  await old.request('state', null, 401)
  await old.request('login', { name: 'titular', password }, 401)
  await owner.request('project', { name: 'wrong' }, 403, { origin: 'https://unknown.invalid' })
  await owner.request('project', { name: 'wrong' }, 403, { 'x-contraprova': '' })
  await owner.request('logout', {})
  await owner.request('state', null, 401)
})
test('Proteção de caso, correção comprovada, custos por modelo e regra imutável', async (t) => {
  const { action, state, owner, p } = await site(t)
  const draft = await action('rule', rule)
  await action('decide', { ruleId: draft.id, status: 'approved' })
  const args = {
    ruleId: draft.id,
    report: sample(),
    agents: ['modelo A', 'modelo B', 'modelo B'],
    totalCents: 31,
    repairCents: 3,
  }
  const one = await action('import', args)
  assert.deepEqual(one.summary.minimal, ['A+B+C'])
  const dashboard = await state()
  assert.equal(
    dashboard.metrics.reduce((a, x) => a + x.spend, 0),
    31,
  )
  assert.equal(
    dashboard.metrics.reduce((a, x) => a + x.repair, 0),
    3,
  )
  assert.deepEqual(
    dashboard.metrics.map((x) => x.failures),
    [1, 1],
  )
  const issue = dashboard.analysis[0]
  await action('regression', { action: 'protect', issueId: issue.id })
  await action('regression', { action: 'resolve', issueId: issue.id, runId: one.id }, 409)
  const pass = await action('import', { ...args, report: sample(false) })
  const closed = await action('regression', { action: 'resolve', issueId: issue.id, runId: pass.id })
  assert.equal(closed.status, 'resolved')
  assert.equal((await owner.request('run?p=' + p.id + '&id=' + one.id)).report.expected, 1200)
  const revision = await action('rule', { ...rule, expected: 1500, supersedes: draft.id })
  await action('decide', { ruleId: revision.id, status: 'approved' })
  assert.equal((await state()).rules.find((r) => r.id === draft.id).status, 'archived')
  await action('import', { ...args, ruleId: revision.id }, 409)
  await action('import', { report: { ...sample(), rows: [] } }, 422)
  assert.equal((await state()).usage, 2)
})
test('Auditoria encontra remoção, skip, mocks e asserções mais fracas', async (t) => {
  const { action } = await site(t)
  const result = await action('audit', {
    diff: 'diff --git a/tests/a.ts b/tests/a.ts\n--- a/tests/a.ts\n+++ b/tests/a.ts\n@@ -8,3 +8,3 @@\n-expect(a).toEqual(2)\n-expect(b).toEqual(3)\n+it.skip("a")\n+expect(a).toBeDefined()\n+vi.mock("pagamento")',
  })
  assert.deepEqual(
    result.findings.map((x) => x.kind),
    ['skip', 'weaker', 'mock', 'removed'],
  )
  assert.equal(result.high, 2)
})
test('Execução local sob demanda em cópias Git, erro, revogação e aprovação', async (t) => {
  const { action, state, root } = await site(t)
  const folder = mkdtempSync(join(tmpdir(), 'cp-work-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const repo = join(folder, 'repo')
  createRepo(repo)
  const sha = (branch) => git(repo, 'rev-parse', branch)
  const r = await action('rule', rule)
  await action('decide', { ruleId: r.id, status: 'approved' })
  const { key } = await action('key')
  const env = {
    CP_URL: root,
    CP_KEY: key,
    CP_MODE: process.env.CP_TEST_DOCKER === '1' ? 'docker' : 'local-trusted',
    CP_REPO: repo,
    CP_ADAPTER: fileURLToPath(new URL('../example/adapter.mjs', import.meta.url)),
    CP_REPEAT: '1',
  }
  let issueId
  for (const ledger of ['ledger', 'trace', 'ledger-fix']) {
    await action('job', {
      base: sha('main'),
      heads: (ledger === 'trace' ? [ledger] : ['stream', 'router', ledger]).map((x) => ({
        sha: sha(x),
        agent: x,
      })),
    })
    const result = await promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
      env: { ...process.env, ...env },
    }).then(
      (r) => ({ ...r, code: 0 }),
      (e) => e,
    )
    assert.equal(result.code, ledger === 'ledger' ? 1 : 0, result.stderr)
    assert.match(result.stdout, ledger === 'ledger' ? / failed/ : / passed/)
    const { analysis, runs } = await state()
    if (ledger === 'ledger') {
      issueId = analysis[0].id
      assert.deepEqual(runs[0].summary.minimal, ['A+B+C'])
      await action('regression', { action: 'protect', issueId })
    } else {
      const trace = ledger === 'trace'
      assert.equal(runs[0].summary.count, trace ? 2 : 8)
      const result = await action(
        'regression',
        { action: 'resolve', issueId, runId: runs[0].id },
        trace ? 409 : 200,
      )
      if (trace) {
        assert.match(result.error, /coverage_missing/)
        assert.equal((await state()).analysis[0].status, 'open')
      } else assert.equal(result.status, 'resolved')
    }
  }
  const s = await state()
  assert.equal(s.runs.length, 3)
  assert.equal(s.runs[0].summary.status, 'passed')
  assert.equal(s.runs[2].summary.status, 'failed')
  await action('key', { revoke: true })
  await assert.rejects(work(env, true), /401/)
})
test('PostgreSQL embarcado executa esquema, transações, cota e rollback', async () => {
  const db = await openStore({}, new PGlite())
  try {
    await assert.rejects(
      db.tx(async (t) => {
        await t.put('user', '', 'abc', { name: 'xyz' })
        throw Error('rollback')
      }),
    )
    assert.equal(await db.tx((t) => t.count('user', '')), 0)
    const results = await Promise.allSettled(
      Array.from({ length: 31 }, () => db.tx((t) => charge(t, { id: 'w', plan: 'free' }))),
    )
    assert.equal(results.filter((v) => v.status === 'fulfilled').length, 30)
    assert.equal((await db.tx((t) => t.list('usage', 'w')))[0].count, 30)
  } finally {
    await db.close()
  }
  const config = pgOptions({
    DATABASE_URL: 'postgres://db.example/test?sslmode=disable',
    PG_CA: 'CA',
    PG_CLIENT_CERT: 'client',
    PG_CLIENT_KEY: 'key',
  })
  assert.deepEqual(config.ssl, { rejectUnauthorized: true, ca: 'CA', cert: 'client', key: 'key' })
  assert.doesNotMatch(config.connectionString, /sslmode/)
})
