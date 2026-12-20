import test from 'node:test'
import assert from 'node:assert/strict'
import { pgOnly } from './postgres.mjs'
import { call, expire, failAudit, fixture, lease, reviewer } from './brain-helpers.mjs'

async function queued(t) {
  const f = await fixture(t)
  const { id } = await f.run('decide', { key: 'd', text: 'Conferir contrato' })
  await f.admin.query(
    `INSERT INTO brain_tasks (workspace_id,project_id,id,decision_id,title,priority)
    VALUES ('space','a','t',$1,'Conferir',1)`,
    [id],
  )
  return f
}

async function snapshot(admin) {
  const result = {}
  for (const table of ['brain_tasks', 'brain_locks', 'brain_operations', 'brain_checkpoints', 'cp_items'])
    result[table] = (await admin.query(`SELECT * FROM ${table} t ORDER BY to_jsonb(t)`)).rows
  return result
}

test(
  '#7 · renovação não muda a versão e revisor libera a reserva do titular em um commit',
  pgOnly,
  async (t) => {
    const { run, connect, admin } = await queued(t)
    const claim = { key: 'assumir', ttlSeconds: 30 }
    const original = await run('claim', claim)
    assert.equal(original.generation, 1)
    assert.equal(original.status, 'in_progress')
    const op = { ...lease(original), key: 'renovar', ttlSeconds: 600 }
    const renewed = await run('renew', op)
    assert.deepEqual(lease(renewed), lease(original))
    assert.ok(renewed.expiresAt > original.expiresAt)
    const other = await connect()
    assert.deepEqual(await call(other, 'renew', op), renewed)
    assert.deepEqual(lease(await run('renew', { ...op, key: 'renovar2' })), lease(original))
    await assert.rejects(run('renew', { ...op, ttlSeconds: 60 }), { status: 409 })
    await assert.rejects(run('renew', { ...op, key: 'zero', ttlSeconds: 0 }), { status: 400 })
    await assert.rejects(run('renew', op, reviewer), { status: 403 })
    await assert.rejects(run('renew', op, { agent: 'bia' }), { status: 403 })
    const done = { ...lease(original), key: 'concluir' }
    await assert.rejects(run('complete', done, { agent: 'bia' }), { status: 403 })
    await assert.rejects(run('release', done, reviewer), { status: 403 })
    const final = await call(other, 'complete', done, reviewer)
    assert.equal(final.status, 'done')
    assert.equal(final.version, original.version + 1)
    assert.deepEqual(await run('complete', done, reviewer), final)
    assert.deepEqual((await admin.query('SELECT holder,expires_at,generation FROM brain_locks')).rows, [
      { holder: null, expires_at: null, generation: 1 },
    ])
    assert.deepEqual(await run('claim', { key: 'próxima' }), { idle: true })
    await assert.rejects(run('renew', op), { status: 409 })
    const activity = (await admin.query("SELECT body FROM cp_items WHERE kind='activity'")).rows.map((r) =>
      JSON.parse(r.body),
    )
    assert.equal(activity.filter((a) => a.event === 'brain.renew').length, 2)
    assert.equal(activity.find((a) => a.event === 'brain.complete').actor, reviewer.agent)
  },
)

test(
  '#7 · cada falha de auditoria desfaz atribuição, renovação ou liberação, inclusive o prazo',
  pgOnly,
  async (t) => {
    const { admin, run } = await queued(t)
    const before = await snapshot(admin)
    await failAudit(admin, async () => {
      await assert.rejects(run('claim', { key: 'a' }), /stop_audit/)
      assert.deepEqual(await snapshot(admin), before)
    })
    const current = await run('claim', { key: 'a', ttlSeconds: 30 })
    const next = await snapshot(admin)
    const op = { key: 'b', ...lease(current) }
    await failAudit(admin, async () => {
      for (const command of ['renew', 'release', 'complete']) {
        await assert.rejects(run(command, op), /stop_audit/)
        assert.deepEqual(await snapshot(admin), next)
      }
    })
    await admin.query(
      "ALTER TABLE brain_operations ADD CONSTRAINT stop_commit CHECK (command <> 'complete') NOT VALID",
    )
    await assert.rejects(run('complete', op, reviewer), /stop_commit/)
    assert.deepEqual(await snapshot(admin), next)
  },
)

test('#7 · liberação e expiração cercam as gerações antigas, mesmo após nova conexão', pgOnly, async (t) => {
  const { run, admin, connect } = await queued(t)
  const a = await run('claim', { key: 'primeira' })
  const release = { key: 'devolver', ...lease(a) }
  assert.equal((await run('release', release)).status, 'todo')
  const b = await run('claim', { key: 'segunda' })
  assert.equal(b.generation, 2)
  const renewal = { key: 'renovar', ...lease(b) }
  await run('renew', renewal)
  await expire(admin, b.taskId)
  await assert.rejects(run('renew', { ...renewal, key: 'tarde' }), { status: 409 })
  await assert.rejects(run('complete', renewal, reviewer), { status: 409 })
  const c = await call(await connect(), 'claim', { key: 'retomar' }, { agent: 'bia' })
  assert.equal(c.generation, 3)
  assert.equal(c.holder, 'bia')
  const before = await snapshot(admin)
  await assert.rejects(run('release', release), { status: 409 })
  await assert.rejects(run('renew', renewal), { status: 409 })
  await assert.rejects(run('claim', { key: 'segunda' }), { status: 409 })
  await assert.rejects(run('release', { ...renewal, version: c.version }), { status: 409 })
  assert.deepEqual(await snapshot(admin), before)
})

test('#7 · disputa entre renovação, expiração e conclusão em sessões independentes', pgOnly, async (t) => {
  const { run, admin, connect } = await queued(t)
  const original = await run('claim', { key: 'reserva' })
  const other = await connect()
  const op = { ...lease(original), key: 'fim' }
  await admin.query('BEGIN')
  await expire(admin, original.taskId)
  const race = Promise.allSettled([run('renew', op), call(other, 'complete', op, reviewer)])
  await admin.query('COMMIT')
  const results = await race
  assert.deepEqual(
    results.map((r) => r.reason?.status),
    [409, 409],
  )
  const next = await call(other, 'claim', { key: 'retoma' }, { agent: 'bia' })
  const finish = { key: 'fim2', ...lease(next) }
  const [renew, done] = await Promise.allSettled([
    call(other, 'renew', finish, { agent: 'bia' }),
    run('complete', finish, reviewer),
  ])
  assert.ok(renew.status === 'fulfilled' || renew.reason.status === 409)
  assert.equal(done.value.status, 'done')
  assert.equal((await admin.query('SELECT * FROM brain_locks WHERE holder IS NOT NULL')).rowCount, 0)
  assert.equal((await admin.query("SELECT * FROM brain_tasks WHERE status='done'")).rowCount, 1)
})
