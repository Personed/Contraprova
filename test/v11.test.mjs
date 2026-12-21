import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pgOnly } from './postgres.mjs'
import { client, mcpSite } from './mcp-client.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRepo } from '../example/build.mjs'
import { git, scanBatch } from '../lib/runner.mjs'
import { inspectWorker, work } from '../worker.mjs'
import { checkDeployment } from '../scripts/deployment.mjs'
import { makeServer } from '../server.js'
import { site, rule, sample } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'

function source(t) {
  const home = mkdtempSync(join(tmpdir(), 'counter-test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  createRepo(repo)
  return {
    CP_REPO: repo,
    CP_MODE: 'local-trusted',
    CP_ADAPTER: fileURLToPath(new URL('../example/adapter.mjs', import.meta.url)),
  }
}
test('#19 · diagnóstico confere o projeto antes de reservar e distingue protocolo incompatível', async (t) => {
  const { root, owner, p, action, state } = await site(t)
  const { key } = await action('key')
  const { id: ruleId } = await action('rule', rule)
  await action('decide', { ruleId, status: 'approved' })
  await action('job', { base: 'a'.repeat(40), heads: [{ sha: 'b'.repeat(40) }] })
  const env = { ...source(t), CP_URL: root, CP_KEY: key, CP_PROJECT: p.id }
  await work(env, true, true)
  await assert.rejects(work({ ...env, CP_PROJECT: 'other' }, true, true), /outro projeto/)
  assert.throws(() => inspectWorker(env, { project: p.id, protocol: 1, base: 'inexistente' }), /referência/)
  assert.throws(
    () =>
      inspectWorker(
        { ...env, CP_AUTHORS: 'abc', CP_GITHUB_REPO: 'o/r' },
        { project: p.id, protocol: 1, base: 'main', repo: 'o/r' },
      ),
    /origin/,
  )
  assert.throws(
    () => inspectWorker(env, { project: p.id, protocol: 1, base: 'main', sha: 'f'.repeat(40) }),
    /base atual/,
  )
  const headers = { authorization: 'Bearer ' + key }
  await owner.request('runner/inspect', {}, 401, {})
  const unsupported = await owner.request('runner/claim', { protocol: 2 }, 200, headers)
  assert.ok(unsupported.idle && unsupported.incompatible)
  const snapshot = await state()
  assert.equal(snapshot.jobs[0].attempts, 0)
  assert.equal(snapshot.workerStatus.status, 'incompatible')
  assert.ok(snapshot.oldestWaitMs >= 0)
  const { q, w } = await openPanel(t, root, owner, root + '/#fila')
  assert.match(q('#view').textContent, /Versão incompatível/)
  w.location.hash = 'integracoes'
  await until(() => q('#view').textContent.includes('COUNTER_TOKEN_'))
  assert.equal(q('#view').textContent.includes(key), false)
  await owner.request('runner/claim', { protocol: 1 }, 200, headers)
  assert.equal((await state()).workerStatus.status, 'ready')
  await action('key', { revoke: true })
  assert.equal((await state()).workerStatus, null)
})
test('#20 · revisão por link reconhece a falha mascarada e protege ações de escrita', async (t) => {
  const { root, owner, p, action, browser } = await site(t)
  const report = (await (await fetch(root + '/demo.json')).json()).find(
    (r) =>
      r.rows.length === 32 &&
      r.rows.find((x) => x.mask === 7)?.value === 2500 &&
      r.rows.find((x) => x.mask === 31)?.value === 1200,
  )
  const { id } = await action('import', { report })
  const { code } = await owner.request('invite', { role: 'viewer' })
  const reader = browser()
  await reader.signup('leitor', code)
  for (const actor of [owner, reader]) {
    const { q } = await openPanel(t, root, actor, root + '/#execucoes/' + p.id + '/' + id)
    await until(() => q('.review-context'))
    const context = q('.review-context')
    assert.match(context.textContent, /Sem decisão vinculada/)
    assert.match(context.textContent, /Sem replay de eventos/)
    assert.match(context.textContent, /D oculta a divergência em A\+B\+C/)
    assert.match(context.textContent, /32\/32 combinações medidas · 30\/120 ordens simuladas/)
    assert.equal(!!context.querySelector('[data-act="protect"]'), actor === owner)
    assert.equal(context.querySelector('[data-act="repeatRun"]'), null)
  }
})
test('#20 · registro antigo permanece legível sem participantes identificados nem vínculos', async (t) => {
  const { root, owner, action, p } = await site(t)
  const { id } = await action('import', { report: sample() })
  const { q } = await openPanel(t, root, owner, root + '/#execucoes/' + p.id + '/' + id, (w) => {
    const request = w.fetch
    w.fetch = async (path, opts) => {
      const res = await request(path, opts)
      if (!path.startsWith('/api/run?')) return res
      const data = await res.json()
      for (const field of ['agents', 'decisions', 'finding']) delete data[field]
      return Response.json(data)
    }
  })
  await until(() => q('.review-context'))
  assert.match(q('dialog').textContent, /Sem identificação/)
  assert.match(q('dialog').textContent, /Sem regra vinculada/)
  assert.match(q('dialog').textContent, /Combinações mínimas · A\+B\+C/)
  assert.equal(q('.review-context button'), null)
})
test('#20 · quatro combinações comparadas pela máscara antes do fechamento', async (t) => {
  const { root, owner, p, action, state } = await site(t)
  const { id: ruleId } = await action('rule', rule)
  await action('decide', { ruleId, status: 'approved' })
  const report = sample(false)
  report.branches.length = 2
  report.rows.length = 4
  report.rows[3].value = 1600
  const { id } = await action('import', { report, ruleId })
  const issueId = (await state()).analysis[0].id
  await action('regression', { action: 'protect', issueId })
  report.rows[3].value = 1200
  report.rows.reverse()
  await action('import', { report, ruleId })
  const { q } = await openPanel(t, root, owner, root + '/#execucoes/' + p.id + '/' + id)
  await until(() => q('.review-context [data-act="resolve"]'))
  q('.review-context [data-act="resolve"]').click()
  await until(() => q('#proofs [data-act="selectProof"]'))
  q('#proofs [data-act="selectProof"]').click()
  assert.equal(q('.comparison h3').ownerDocument.activeElement, q('.comparison h3'))
  assert.match(q('.comparison').textContent, /4\/4 passaram/)
  assert.match(q('.comparison').textContent, /A\+B1\.600 tokens1\.200 tokensCorrigida/)
  q('dialog form').requestSubmit()
  await until(() => q('#findings').textContent.includes('Resolvida'))
  assert.equal((await state()).openTotal, 0)
})
test('#22 · conflito, erro e instabilidade independentes por regra e repetição', (t) => {
  const { CP_REPO: repo } = source(t)
  function run(shared) {
    let n = 0
    const batch = [() => '1200', () => 'texto', () => String(++n % 2)].map((measure, i) => ({
      measure,
      rule: 'Teste ' + i,
      unit: 'tokens',
      expected: 1200,
    }))
    const result = (shared ? [batch] : batch.map((r) => [r])).flatMap((rules) =>
      scanBatch({ repo, base: 'main', branches: ['trace', 'batch'], rules, repeat: 2 }),
    )
    assert.equal(n, 6)
    return result
  }
  const reports = run(true)
  assert.deepEqual(reports, run(false))
  for (const r of reports) assert.equal(r.rows.at(-1).error, 'merge')
  assert.equal(reports[0].rows[0].value, 1200)
  assert.equal(reports[1].rows[0].error, 'probe')
  assert.equal(reports[2].rows[0].error, 'unstable')
})
test('#39 · paridade recusa SHA ausente, versão divergente e ativo alterado, somente com GET', async (t) => {
  const revision = 'f'.repeat(40)
  const server = makeServer({ revision }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const root = 'http://127.0.0.1:' + server.address().port
  await checkDeployment(root, fetch, revision)
  await assert.rejects(checkDeployment(root, fetch, 'e'.repeat(40)), /healthz/)
  for (const replacement of [
    { ok: true, revision, version: '0.1.0' },
    { ok: true, revision: null, version: '1.1.0-rc.1' },
  ]) {
    await assert.rejects(
      checkDeployment(root, async () => Response.json(replacement), revision),
      /healthz/,
    )
  }
  await assert.rejects(
    checkDeployment(
      root,
      async (url, options) => {
        assert.equal(options.method, 'GET')
        assert.equal(options.credentials, 'omit')
        assert.equal(options.redirect, 'error')
        if (url.endsWith('/results.mjs'))
          return new Response('diferente', { headers: { 'content-type': 'text/javascript' } })
        return fetch(url, options)
      },
      revision,
    ),
    /results.mjs/,
  )
})

test(
  '#39 · piloto isolado com dois agentes MCP, revisão e prova do executor em 32 estados',
  pgOnly,
  async (t) => {
    const begin = performance.now()
    const { owner, action, p, state, root, create, browser } = await mcpSite(t)
    const editor = browser()
    const invite = await owner.request('invite', { role: 'editor' })
    await editor.signup('revisor', invite.code)
    const agent = client(root, (await create('origem')).key)
    const second = client(root, (await create('revisor', 'read')).key)
    const decision = await agent.tool('register_decision', {
      key: 'contract',
      text: 'Debitar o total uma única vez',
    })
    const { id: ruleId } = await editor.request('rule', { project: p.id, ...rule })
    await action('decide', { ruleId, status: 'approved' })
    await agent.tool('create_task', { key: 'task', decisionId: decision.id, title: 'Conferir o total' })
    const task = await agent.tool('claim_task', { key: 'start' })
    const { key } = await action('key')
    const env = { ...source(t), CP_URL: root, CP_KEY: key, CP_PROJECT: p.id, CP_REPEAT: '2' }
    const sha = (ref) => git(env.CP_REPO, 'rev-parse', ref)
    const measure = async (ledger, expected) => {
      await action('job', {
        base: sha('main'),
        heads: ['stream', 'router', ledger, 'batch', 'model'].map((agent) => ({ agent, sha: sha(agent) })),
      })
      const cli = await promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
        env: { ...process.env, ...env },
      }).then(
        () => 0,
        (e) => e.code,
      )
      assert.equal(cli, expected)
      return (await state()).runs[0]
    }
    await work(env, true, true)
    const failed = await measure('ledger', 1)
    assert.equal(failed.summary.rollout.failed, 30)
    assert.equal(failed.summary.finalPassed, true)
    const issue = (await state()).analysis[0]
    const review = (action, extra = {}) =>
      editor.request('regression', { project: p.id, issueId: issue.id, action, ...extra })
    await review('protect')
    const fixed = await measure('ledger-fix', 0)
    assert.equal(fixed.summary.passed, 32)
    await review('resolve', { runId: fixed.id, lastRun: failed.id })
    const context = await agent.tool('get_project_context')
    const run = context.runs.find((r) => r.id === fixed.id)
    const proof = {
      ruleId,
      ruleRevision: run.ruleRevision,
      runId: fixed.id,
      runRevision: run.runRevision,
      caseId: issue.id,
      caseRevision: context.cases[0].caseRevision,
    }
    await agent.tool('save_checkpoint', {
      key: 'done',
      taskId: task.taskId,
      generation: task.generation,
      version: task.version,
      decisionId: decision.id,
      progress: 95,
      summary: '32 estados verificados',
      proof,
    })
    const result = await second.tool('get_project_context', { taskId: task.taskId })
    assert.equal(result.proofs[0].status, 'passed')
    assert.equal(result.proofs[0].reviewPath, '/#execucoes/' + p.id + '/' + fixed.id)
    assert.equal(result.cases[0].status, 'resolved')
    assert.equal((await state()).openTotal, 0)
    assert.equal(
      (await editor.request('run?p=' + p.id + '&id=' + fixed.id)).decisions[0].text,
      'Debitar o total uma única vez',
    )
    t.diagnostic('Piloto sintético em ms até a prova vinculada · ' + Math.round(performance.now() - begin))
  },
)

test('#39 · valida somente a contagem do instrumento, sem simular aceite humano', async () => {
  const { summarize } = await import('../scripts/pilot.mjs')
  const rows = Array.from({ length: 5 }, (_, i) => ({ correct: i !== 0, seconds: 30 }))
  assert.deepEqual(summarize(rows), { sample: 5, correct: 4, within30s: 4, meetsTarget: true })
  rows[1].seconds = 30.001
  assert.equal(summarize(rows).meetsTarget, false)
  assert.throws(() => summarize(rows.slice(1)))
  for (const invalid of [{ seconds: -1 }, { seconds: 0 }, { correct: 'false' }, { id: 'privado' }])
    assert.throws(() => summarize([...rows.slice(1), { ...rows[0], ...invalid }]))
})
