import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { once } from 'node:events'
import { fork } from 'node:child_process'
import { pgOnly } from './postgres.mjs'
import { rule, sample } from './helpers.mjs'
import { client, mcpSite } from './mcp-client.mjs'
import { failAudit, lease, vector } from './brain-helpers.mjs'

const command = (name, args) => ({
  id: 4,
  jsonrpc: '2.0',
  method: 'tools/call',
  params: { name, arguments: args },
})
const decision = { key: 'decisão', text: 'Manter o total por geração' }
const context = 'get_project_context'
const create = (agent, d) =>
  agent.tool('create_task', { key: 't', title: 'Conferir contador', decisionId: d.id })

async function instance(t, env) {
  const process = fork(new URL('./mcp-instance.mjs', import.meta.url), { env })
  const exited = once(process, 'exit')
  t.after(async () => {
    if (process.connected) process.disconnect()
    await exited
  })
  const root = await Promise.race([once(process, 'message').then(([url]) => url), exited.then(() => null)])
  assert.ok(root)
  return {
    root,
    stop: async () => {
      process.disconnect()
      await exited
    },
  }
}

test(
  '#13 · cinco clientes HTTP, apenas um vencedor, rollback de auditoria e retomada após expiração',
  pgOnly,
  async (t) => {
    const { create: issue, admin, listen } = await mcpSite(t)
    const starts = await Promise.allSettled(
      Array.from({ length: 5 }, async (_, i) => {
        const { key } = await issue('agente-' + i)
        return client(await listen(), key)
      }),
    )
    // Aguardar todas as aberturas antes de permitir a limpeza do schema, mesmo em caso de falha.
    const clients = starts.map((result) => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
    const d = await clients[0].tool('register_decision', decision)
    const task = await create(clients[0], d)
    const results = await Promise.all(
      clients.map((m) => m.tool('claim_task', { key: 'disputar', ttlSeconds: 60 })),
    )
    assert.equal(results.filter((r) => r.idle).length, 4)
    const index = results.findIndex((r) => !r.idle)
    const a = clients[index],
      b = clients[(index + 1) % clients.length],
      won = results[index]
    assert.equal(won.holder, 'agente-' + index)
    assert.equal(won.taskId, task.taskId)
    assert.deepEqual(await a.tool('claim_task', { key: 'disputar', ttlSeconds: 60 }), won)
    assert.equal(
      (await admin.query('SELECT * FROM brain_locks WHERE expires_at>clock_timestamp()')).rowCount,
      1,
    )
    const renewal = { key: 'renovar', ...lease(won), ttlSeconds: 3600 }
    const renewed = await a.tool('renew_task', renewal)
    assert.ok(Date.parse(renewed.expiresAt) > Date.parse(won.expiresAt))
    await b.tool('renew_task', renewal, 403)
    const save = {
      ...lease(won),
      key: 'gravar',
      decisionId: d.id,
      progress: 35,
      summary: 'Reprodução isolada',
    }
    await b.tool('save_checkpoint', save, 403)
    const snapshot = async () =>
      (
        await admin.query(`SELECT
    (SELECT jsonb_agg(t) FROM brain_tasks t) AS tasks,
    (SELECT jsonb_agg(l) FROM brain_locks l) AS locks,
    (SELECT count(*) FROM brain_checkpoints) AS checkpoints,
    (SELECT count(*) FROM brain_operations) AS operations,
    (SELECT count(*) FROM cp_items WHERE kind='activity') AS audit`)
      ).rows
    const initial = await snapshot()
    await failAudit(admin, async () => {
      const res = await a.post(command('save_checkpoint', save))
      assert.equal(res.status, 503)
      assert.deepEqual(await snapshot(), initial)
    })
    const saved = await a.tool('save_checkpoint', save)
    assert.deepEqual(await a.tool('save_checkpoint', save), saved)
    await a.tool('save_checkpoint', { ...save, key: 'velha' }, 409)
    await admin.query(
      "UPDATE brain_locks SET expires_at=clock_timestamp()-interval '1 second' WHERE task_id=$1",
      [task.taskId],
    )
    await a.tool('renew_task', { ...renewal, key: 'expirou', version: saved.version }, 409)
    const next = await b.tool('claim_task', { key: 'outra' })
    assert.equal(next.checkpoint.id, saved.id)
    assert.equal(next.generation, won.generation + 1)
    await a.tool('save_checkpoint', { ...save, key: 'usurpação', version: next.version }, 409)
    await a.tool('save_checkpoint', save, 409)
    await a.tool('complete_task', { key: 'alheia', ...lease(next) }, 403)
    assert.equal((await b.tool('complete_task', { key: 'fim', ...lease(next) })).status, 'done')
    assert.equal((await admin.query('SELECT * FROM brain_checkpoints')).rowCount, 1)
    assert.equal(
      (
        await admin.query(
          "SELECT * FROM cp_items WHERE kind='activity' AND body::jsonb->>'event'='brain.checkpoint'",
        )
      ).rowCount,
      1,
    )
  },
)

test(
  '#13 · resposta perdida após commit, reinício do processo e passagem da tarefa com decisão, prova e checkpoint',
  pgOnly,
  async (t) => {
    const { env, admin, action, root, create: issue, state } = await mcpSite(t)
    const { id: ruleId } = await action('rule', rule)
    await action('decide', { ruleId, status: 'approved' })
    await action('import', { ruleId, report: sample() })
    const ana = await issue('ana'),
      bia = await issue('bia')
    const first = await instance(t, env)
    const a = client(first.root, ana.key),
      b = client(root, bia.key)
    assert.deepEqual(await a.init(), [
      context,
      'register_decision',
      'link_proof',
      'create_task',
      'claim_task',
      'renew_task',
      'save_checkpoint',
      'release_task',
      'complete_task',
      'transfer_case_v1',
    ])
    const {
      runs: [run],
      cases: [finding],
    } = await b.tool(context)
    const proof = {
      ruleId,
      ruleRevision: run.ruleRevision,
      runId: run.id,
      runRevision: run.runRevision,
      caseId: finding.id,
      caseRevision: finding.caseRevision,
    }
    const d = await a.tool('register_decision', decision)
    const link = { key: 'prova', decisionId: d.id, revision: d.revision, proof }
    const ref = await a.tool('link_proof', link)
    assert.deepEqual(await a.tool('link_proof', link), ref)
    const task = await create(a, d)
    const claim = await a.tool('claim_task', { key: 'reservar' })
    const save = {
      ...lease(claim),
      decisionId: d.id,
      key: 'salvar',
      progress: 60,
      summary: 'Verificar último lote',
      embedding: vector([1, 0]),
      proof,
    }
    const res = await a.post(command('save_checkpoint', save))
    assert.equal(res.status, 200)
    await res.body.cancel()
    await first.stop()
    const initial = await b.tool(context, { taskId: task.taskId, embedding: save.embedding })
    const c = initial.selectedTask.checkpoint
    assert.equal(c.summary, save.summary)
    assert.equal(c.decisionId, d.id)
    assert.equal(initial.matches[0].id, c.id)
    assert.equal(initial.proofs.length, 2)
    const linked = initial.proofs.find((p) => p.checkpointId === c.id)
    assert.equal(linked.taskId, task.taskId)
    assert.equal(linked.checkpointRevision, c.revision)
    assert.equal(linked.status, run.status)
    assert.equal(linked.caseId, finding.id)
    assert.deepEqual(await b.tool('claim_task', { key: 'esperar' }), { idle: true })
    const restarted = await instance(t, env)
    const a2 = client(restarted.root, ana.key)
    assert.deepEqual(await a2.tool('register_decision', decision), d)
    await a2.tool('register_decision', { ...decision, text: 'outro pedido' }, 409)
    const replay = await a2.tool('save_checkpoint', save)
    assert.equal(replay.id, c.id)
    assert.equal(replay.proofId, linked.id)
    assert.equal((await admin.query('SELECT * FROM brain_decisions')).rowCount, 1)
    assert.equal((await admin.query('SELECT * FROM brain_checkpoints')).rowCount, 1)
    assert.equal((await admin.query('SELECT * FROM brain_proofs')).rowCount, 2)
    await a2.tool('release_task', { key: 'liberar', ...lease(replay) })
    const next = await b.tool('claim_task', { key: 'retomar' })
    assert.deepEqual(next.checkpoint, c)
    assert.equal(next.generation, claim.generation + 1)
    await a2.tool('release_task', { key: 'velha', ...lease(replay) }, 409)
    const second = await b.tool('save_checkpoint', {
      ...save,
      ...lease(next),
      progress: 90,
      summary: 'Revisado',
    })
    assert.equal(second.author, 'bia')
    assert.equal((await b.tool('complete_task', { key: 'fim', ...lease(second) })).status, 'done')
    assert.equal((await state()).analysis[0].status, 'open')
  },
)

test(
  '#10 e #13 · a transação revalida o token após a leitura do corpo. Sem delegação ou poderes administrativos',
  pgOnly,
  async (t) => {
    const { root, create: issue, action, admin } = await mcpSite(t)
    const token = await issue('ana')
    const a = client(root, token.key)
    await a.init()
    for (const name of [
      'approve_rule',
      'change_policy',
      'close_regression',
      'billing',
      'decide',
      'resolve',
      'checkout',
    ])
      assert.equal((await a.call(name)).error.code, -32602)
    for (const extra of [
      { agent: 'bia' },
      { author: 'bia' },
      { role: 'reviewer' },
      { projectId: 'B' },
      { text: token.key },
      { text: 'a\0b' },
      { key: token.key },
    ]) {
      await a.tool('register_decision', { ...decision, ...extra }, 400)
    }
    const msg = command('register_decision', decision)
    const { id, ...notification } = msg
    assert.equal((await a.post(notification)).status, 202)
    const req = request(root + '/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token.key,
        Expect: '100-continue',
        'Content-Type': 'application/json',
      },
    })
    const response = once(req, 'response')
    req.flushHeaders()
    await once(req, 'continue')
    const body = JSON.stringify(msg)
    req.write(body.slice(0, -1))
    await action('mcp-token', { action: 'revoke', id: token.id, agent: token.agent })
    req.end(body.slice(-1))
    const [res] = await response
    res.resume()
    assert.equal(res.statusCode, 401)
    await a.rpc('tools/call', msg.params, 401)
    assert.equal((await admin.query('SELECT * FROM brain_operations')).rowCount, 0)
    assert.equal((await admin.query('SELECT * FROM brain_decisions')).rowCount, 0)
    assert.ok(!JSON.stringify((await admin.query('SELECT * FROM cp_items')).rows).includes(token.key))
  },
)
