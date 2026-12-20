import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { rule } from './helpers.mjs'
import { contractOf } from '../platform/evidence.mjs'
import { pgOnly } from './postgres.mjs'
import { call, fixture, lease, vector } from './brain-helpers.mjs'

// A CI usa os binários da própria imagem PostgreSQL. Localmente use os clientes da mesma versão.
function pgTool(name, args, input) {
  const url = new URL(process.env.CP_TEST_POSTGRES)
  const destination = [
    '-U',
    decodeURIComponent(url.username),
    '-d',
    decodeURIComponent(url.pathname.slice(1)),
  ]
  const container = process.env.CP_TEST_PG_CONTAINER
  if (container)
    return execFileSync('docker', ['exec', '-i', container, name, ...destination, ...args], { input })
  return execFileSync(name, [...destination, ...args], {
    input,
    env: {
      ...process.env,
      PGHOST: url.hostname,
      PGPORT: url.port || '5432',
      PGPASSWORD: decodeURIComponent(url.password),
    },
  })
}

test(
  '#9 · backup PostgreSQL real restaura histórico, busca e confirmações em schema limpo',
  pgOnly,
  async (t) => {
    const { run, admin, schema, connect, store } = await fixture(t)
    const op = { key: 'registro', text: 'Comprovar restauração', embedding: vector([1, 2]) }
    const decision = await run('decide', op)
    await run('decide', { ...op, key: 'revisão', supersedes: decision.id })
    const task = await run('createTask', { key: 't', decisionId: decision.id, title: 'Preparar' })
    await run('createTask', {
      key: 't2',
      decisionId: decision.id,
      title: 'Verificar',
      dependencies: [task.taskId],
    })
    const claim = await run('claim', { key: 'iniciar' })
    const proof = { ruleId: 'regra', ruleRevision: contractOf(rule), runId: 'execucao', runRevision: 1 }
    await store.tx(async (db) => {
      await db.put('rule', 'a', proof.ruleId, { ...rule, id: proof.ruleId, status: 'approved' })
      await db.put('run', 'a', proof.runId, {
        id: proof.runId,
        started: proof.runRevision,
        ruleId: proof.ruleId,
        scope: { project: 'a', contract: proof.ruleRevision },
        summary: { status: 'passed' },
      })
    })
    const step = {
      proof,
      ...lease(claim),
      key: 'progresso',
      decisionId: decision.id,
      summary: 'Etapa persistida',
      progress: 55,
      embedding: vector([1, 0, 0]),
    }
    const saved = await run('checkpoint', step)
    const backup = pgTool('pg_dump', ['-Fc', '-n', schema])
    await admin.query(`ALTER SCHEMA ${schema} RENAME TO ${schema}_before`)
    try {
      pgTool('pg_restore', ['--single-transaction', '--no-owner', '--no-acl'], backup)
      const restored = await connect()
      assert.deepEqual(await call(restored, 'decide', op), decision)
      assert.equal((await call(restored, 'search', { text: 'restauração' })).items.length, 2)
      assert.equal((await call(restored, 'search', { embedding: op.embedding })).items.length, 2)
      assert.deepEqual(await call(restored, 'checkpoint', step), saved)
      const context = await call(restored, 'getProjectContext', {})
      assert.equal(context.proofs[0].id, saved.proofId)
      assert.equal(context.proofs[0].status, 'passed')
      assert.equal((await call(restored, 'getTask', task.taskId)).checkpoint.id, saved.id)
      assert.equal((await call(restored, 'search', { embedding: step.embedding })).items[0].id, saved.id)
      for (const table of [
        'cp_version',
        'cp_items',
        'brain_decisions',
        'brain_operations',
        'brain_proofs',
        'brain_tasks',
        'brain_dependencies',
        'brain_locks',
        'brain_checkpoints',
      ]) {
        const snapshot = async (name) =>
          (await admin.query(`SELECT to_jsonb(t) AS snapshot FROM ${name}.${table} t ORDER BY to_jsonb(t)`))
            .rows
        assert.deepEqual(await snapshot(schema), await snapshot(schema + '_before'), table)
      }
    } finally {
      await admin.query(`DROP SCHEMA ${schema}_before CASCADE`)
    }
  },
)
