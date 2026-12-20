import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pgOnly } from './postgres.mjs'
import { call, expire, failAudit, fixture, identity, lease, reviewer, vector } from './brain-helpers.mjs'

async function queue(t) {
  const f = await fixture(t)
  const decision = { key: 'd1', text: 'Aplicar contrato' }
  const a = await f.run('decide', decision)
  const b = await f.run('decide', decision, { projectId: 'b' })
  const task = { key: 'contrato', decisionId: a.id, title: 'Implementar', priority: 1 }
  const first = await f.run('createTask', task)
  const second = await f.run('createTask', { ...task, decisionId: b.id }, { projectId: 'b' })
  return { ...f, task, first, second }
}

function save(claim, key = 'salvar') {
  return {
    key,
    ...lease(claim),
    decisionId: claim.decisionId,
    progress: 40,
    summary: 'Preparação concluída',
    embedding: vector([1, 0]),
  }
}

test(
  '#8 · operações repetidas e dependências locais, sem ciclos ou IDs de outro projeto',
  pgOnly,
  async (t) => {
    const { run, connect, task, first, second, admin } = await queue(t)
    assert.deepEqual(await call(await connect(), 'createTask', task), first)
    await assert.rejects(run('createTask', { ...task, priority: 3 }), { status: 409 })
    await assert.rejects(run('createTask', { ...task, key: 'outra', decisionId: second.decisionId }), {
      status: 404,
    })
    await assert.rejects(run('getTask', second.taskId), { status: 404 })
    for (const dependencies of [[first.taskId, first.taskId], [second.taskId], ['ausente']])
      await assert.rejects(run('createTask', { ...task, key: 'inválida', dependencies }), { status: 409 })
    const child = await run('createTask', { ...task, key: 'filha', dependencies: [first.taskId] })
    const last = await run('createTask', { ...task, key: 'fim', dependencies: [child.taskId] })
    const add = (dep) =>
      admin.query("INSERT INTO brain_dependencies VALUES ('space','a',$1,$2)", [first.taskId, dep])
    await assert.rejects(add(first.taskId), { code: '23514' })
    await assert.rejects(add(last.taskId), /Ciclo/)
    await assert.rejects(add(second.taskId), { code: '23503' })
    assert.equal((await admin.query('SELECT * FROM brain_tasks')).rowCount, 4)
    assert.deepEqual((await run('getTask', last.taskId)).dependencies, [child.taskId])
  },
)

test(
  '#8 · cinco pools, uma única atribuição e uma dependência de prioridade maior ainda bloqueada',
  pgOnly,
  async (t) => {
    const { task, first, run, connect, admin } = await queue(t)
    const child = await run('createTask', {
      ...task,
      key: 'final',
      priority: 100,
      dependencies: [first.taskId],
    })
    const clients = await Promise.all(Array.from({ length: 5 }, () => connect()))
    const results = await Promise.all(
      clients.map((s, i) => call(s, 'claim', { key: 'assumir' }, { agent: 'agente' + i })),
    )
    assert.equal(results.filter((r) => r.idle).length, 4)
    const index = results.findIndex((r) => !r.idle)
    const winner = results[index]
    assert.equal(winner.taskId, first.taskId)
    assert.equal(winner.holder, 'agente' + index)
    assert.deepEqual(
      await call(clients[index], 'claim', { key: 'assumir' }, { agent: winner.holder }),
      winner,
    )
    assert.equal(
      (await admin.query('SELECT * FROM brain_locks WHERE expires_at>clock_timestamp()')).rowCount,
      1,
    )
    assert.equal(
      (
        await admin.query(
          "SELECT * FROM cp_items WHERE kind='activity' AND body::jsonb->>'event'='brain.claim'",
        )
      ).rowCount,
      1,
    )
    assert.deepEqual(await run('claim', { key: 'vazia' }), { idle: true })
    await run('complete', { key: 'fim', ...lease(winner) }, reviewer)
    assert.deepEqual(await run('claim', { key: 'vazia' }), { idle: true })
    assert.equal((await run('claim', { key: 'outra' })).taskId, child.taskId)
    t.diagnostic('5 sessões, 1 reserva, 1 auditoria de atribuição, 4 respostas sem tarefa.')
  },
)

test('#8 · ordenação por prioridade, criação e ID tem desempate estável', pgOnly, async (t) => {
  const { task, first, run, admin } = await queue(t)
  const ids = []
  for (const key of ['c', 'd']) ids.push((await run('createTask', { ...task, key, priority: 2 })).taskId)
  await admin.query("UPDATE brain_tasks SET created_at='2026-01-01' WHERE priority=2")
  const later = await run('createTask', { ...task, priority: 2, key: 'mais tarde' })
  for (const want of [...ids.sort(), later.taskId, first.taskId]) {
    const claim = await run('claim', { key: want })
    assert.equal(claim.taskId, want)
  }
})

test(
  '#8 · checkpoint atômico, falha da auditoria, versão e reenvio após perda da resposta',
  pgOnly,
  async (t) => {
    const { run, admin, connect, second } = await queue(t)
    const a = await run('claim', { key: 'primeira' })
    const op = save(a)
    await assert.rejects(run('checkpoint', op, { agent: 'bia' }), { status: 403 })
    await assert.rejects(run('checkpoint', op, reviewer), { status: 403 })
    await assert.rejects(run('checkpoint', { ...op, decisionId: second.decisionId }), { status: 409 })
    await assert.rejects(run('checkpoint', { ...op, generation: 42 }), { status: 409 })
    const other = await connect()
    const before = await call(other, 'getTask', a.taskId)
    await failAudit(admin, () => assert.rejects(run('checkpoint', op), /stop_audit/))
    assert.deepEqual(await call(other, 'getTask', a.taskId), before)
    assert.equal((await admin.query('SELECT * FROM brain_checkpoints')).rowCount, 0)
    const [saved, repeated] = await Promise.all([run('checkpoint', op), call(other, 'checkpoint', op)])
    assert.deepEqual(saved, repeated)
    assert.equal(saved.revision, a.version + 1)
    assert.equal(saved.author, a.holder)
    assert.deepEqual(await call(await connect(), 'checkpoint', op), saved)
    await assert.rejects(run('checkpoint', { ...op, progress: 99 }), { status: 409 })
    await assert.rejects(run('checkpoint', { ...op, key: 'nova' }), { status: 409 })
    const current = await call(other, 'getTask', a.taskId, { role: 'reader' })
    assert.equal(current.progress, 40)
    assert.equal(current.checkpoint.id, saved.id)
    assert.equal(current.checkpoint.decisionId, a.decisionId)
    assert.equal(current.checkpoint.generation, a.generation)
    assert.equal((await admin.query('SELECT * FROM brain_checkpoints')).rowCount, 1)
    assert.equal(
      (
        await admin.query(
          "SELECT * FROM cp_items WHERE kind='activity' AND body::jsonb->>'event'='brain.checkpoint'",
        )
      ).rowCount,
      1,
    )
    for (const q of [{ text: 'preparação' }, { embedding: op.embedding }]) {
      assert.deepEqual(
        (await run('search', q)).items.map((x) => x.id),
        [saved.id],
      )
      assert.deepEqual((await run('search', q, { projectId: 'b' })).items, [])
    }
  },
)

test(
  '#8 · outro processo retoma a última revisão após expiração e recusa a geração anterior',
  pgOnly,
  async (t) => {
    const { run, admin, env } = await queue(t)
    const first = await run('claim', { key: 'primeira' })
    const op = save(first)
    const a = await run('checkpoint', op)
    const b = await run('checkpoint', {
      ...op,
      key: 'depois',
      version: a.version,
      progress: 70,
      summary: 'Revisado',
    })
    await expire(admin, first.taskId)
    await assert.rejects(run('checkpoint', { ...op, version: b.version, key: 'expirou' }), { status: 409 })
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { openStore } from './platform/store.mjs'
    const store = await openStore(process.env)
    const response = await store.tx(async db => {
      const brain = await db.brain(JSON.parse(process.env.BRAIN_IDENTITY))
      return brain.claim({ key: 'segunda' })
    })
    await store.close()
    console.log(JSON.stringify(response))
  `,
      ],
      { env: { ...env, BRAIN_IDENTITY: JSON.stringify({ ...identity, agent: 'bia' }) } },
    )
    const next = JSON.parse(stdout)
    assert.equal(next.holder, 'bia')
    assert.equal(next.generation, 2)
    assert.equal(next.progress, 70)
    assert.equal(next.checkpoint.id, b.id)
    assert.equal(next.checkpoint.summary, 'Revisado')
    assert.equal(next.checkpoint.revision, b.revision)
    assert.equal(next.checkpoint.author, first.holder)
    await assert.rejects(run('checkpoint', op), { status: 409 })
    await assert.rejects(run('checkpoint', { ...op, key: 'obsoleto', version: next.version }), {
      status: 409,
    })
    const after = await run('checkpoint', { ...save(next), progress: 90 }, { agent: 'bia' })
    assert.equal(after.generation, 2)
    assert.equal((await run('getTask', next.taskId)).checkpoint.id, after.id)
  },
)
