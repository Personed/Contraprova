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
    return execFileSync('docker', ['exec', '-i', container, name, ...destination, ...args], {
      input,
      stdio: 'pipe',
    })
  return execFileSync(name, [...destination, ...args], {
    input,
    stdio: 'pipe',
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
    await store.tx(async (db) => {
      await db.put('finding', 'a', 'incident', {
        id: 'incident',
        status: 'open',
        requiredSource: 'worker',
        lastRun: 'execucao',
      })
      await db.put('queue', 'a', 'pending', { id: 'pending' })
      await db.put('job', 'a', 'pending', { id: 'pending', status: 'waiting', attempts: 0 })
    })
    // Forma de instalação anterior à v1.1, com o mesmo esquema v4 e sem o novo índice.
    await admin.query('DROP INDEX cp_queue_fifo')
    const backupStart = performance.now()
    const backup = pgTool('pg_dump', ['-Fc', '-n', schema])
    const backupMs = Math.round(performance.now() - backupStart)
    await admin.query(`ALTER SCHEMA ${schema} RENAME TO ${schema}_before`)
    try {
      const restore = (data) => pgTool('pg_restore', ['--single-transaction', '--no-owner', '--no-acl'], data)
      assert.throws(() => restore(backup.subarray(0, Math.floor(backup.length * 0.75))))
      assert.equal((await admin.query('SELECT to_regnamespace($1) AS ns', [schema])).rows[0].ns, null)
      const start = performance.now()
      restore(backup)
      const restored = await connect()
      await restored.tx(async (db) => {
        assert.equal((await db.get('finding', 'a', 'incident')).requiredSource, 'worker')
        assert.equal((await db.nextQueued('a', Date.now())).job.id, 'pending')
      })
      await connect()
      assert.equal(
        (
          await admin.query(
            "SELECT count(*) FROM pg_indexes WHERE schemaname=$1 AND indexname='cp_queue_fifo'",
            [schema],
          )
        ).rows[0].count,
        '1',
      )
      t.diagnostic(JSON.stringify({ backupMs, restoreAndReopenMs: Math.round(performance.now() - start) }))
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
