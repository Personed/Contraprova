import test from 'node:test'
import assert from 'node:assert/strict'
import { pgOnly } from './postgres.mjs'
import { rule, sample } from './helpers.mjs'
import { mcpSite } from './mcp-client.mjs'
import { call, lease } from './brain-helpers.mjs'
import { contractOf } from '../platform/evidence.mjs'

async function evidence(t) {
  const f = await mcpSite(t)
  const { id: ruleId } = await f.action('rule', rule)
  await f.action('decide', { ruleId, status: 'approved' })
  const run = await f.action('import', { ruleId, report: sample() })
  const [issue] = (await f.state()).analysis
  const proof = {
    ruleId,
    ruleRevision: contractOf(rule),
    runId: run.id,
    runRevision: run.started,
    caseId: issue.id,
    caseRevision: issue.sequence,
  }
  const who = { workspaceId: f.owner.workspace, projectId: f.p.id, agent: 'autor', role: 'coordinator' }
  const write = (op, args) => call(f.api.store, op, args, who)
  return { ...f, who, write, proof }
}

async function snapshot(admin) {
  const out = {}
  for (const name of [
    'cp_items',
    'brain_decisions',
    'brain_tasks',
    'brain_locks',
    'brain_checkpoints',
    'brain_proofs',
    'brain_operations',
  ])
    out[name] = (await admin.query(`SELECT to_jsonb(t) AS record FROM ${name} t ORDER BY to_jsonb(t)`)).rows
  return out
}

test(
  '#11 · falhas antes e depois de cada escrita desfazem decisão, checkpoint, prova, auditoria e resposta',
  pgOnly,
  async (t) => {
    const { admin, write, proof, connect, who } = await evidence(t)
    await admin.query(`CREATE FUNCTION stop_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'interrupção injetada'; END $$`)
    async function abortEach(operation, payload, tables) {
      const initial = await snapshot(admin)
      for (const table of [...tables, 'brain_proofs', 'cp_items', 'brain_operations']) {
        for (const when of ['BEFORE', 'AFTER']) {
          const action = table === 'brain_tasks' ? 'UPDATE' : 'INSERT'
          await admin.query(
            `CREATE TRIGGER stop ${when} ${action} ON ${table} FOR EACH ROW EXECUTE FUNCTION stop_write()`,
          )
          try {
            await assert.rejects(write(operation, payload), /interrupção injetada/)
            assert.deepEqual(await snapshot(admin), initial, when + ' ' + table)
          } finally {
            await admin.query(`DROP TRIGGER stop ON ${table}`)
          }
        }
      }
    }
    const create = { key: 'd', text: 'Definir contrato', proof }
    await abortEach('decide', create, ['brain_decisions'])
    const decision = await write('decide', create)
    await write('createTask', { key: 't', decisionId: decision.id, title: 'Verificar regra' })
    const task = await write('claim', { key: 'a' })
    const save = { ...lease(task), key: 's', decisionId: decision.id, progress: 42, summary: 'Medido', proof }
    await abortEach('checkpoint', save, ['brain_checkpoints', 'brain_tasks'])
    const other = await connect()
    const [a, b] = await Promise.all([write('checkpoint', save), call(other, 'checkpoint', save, who)])
    assert.deepEqual(a, b)
    assert.equal((await admin.query('SELECT * FROM brain_proofs')).rowCount, 2)
    assert.equal((await admin.query('SELECT * FROM brain_checkpoints')).rowCount, 1)
    assert.deepEqual(await call(await connect(), 'checkpoint', save, who), a)
    assert.deepEqual(await call(other, 'decide', create, who), decision)
    await assert.rejects(write('checkpoint', { ...save, proof: { ...proof, runRevision: 999 } }), {
      status: 409,
    })
    const link = (await admin.query('SELECT * FROM brain_proofs WHERE id=$1', [a.proofId])).rows[0]
    assert.equal(link.checkpoint_id, a.id)
    assert.equal(link.decision_id, decision.id)
    assert.equal(link.run_id, proof.runId)
    assert.equal(link.case_id, proof.caseId)
    assert.equal(link.status, undefined)
    t.diagnostic(
      '18 interrupções antes e depois das escritas. Nenhum estado parcial na conexão independente.',
    )
  },
)

test(
  '#11 · referências por projeto e revisão, vínculo posterior, rejeição de caso alheio e de veredito declarado',
  pgOnly,
  async (t) => {
    const { write, owner, admin, action, proof, state, api, who } = await evidence(t)
    const d = await write('decide', { key: 'd', text: 'Analisar ocorrência' })
    const op = { key: 'p', decisionId: d.id, revision: 1, proof }
    const other = await owner.request('project', { name: 'Dados de consumo' })
    const second = await call(
      api.store,
      'decide',
      { key: 'd', text: 'Projeto B' },
      { ...who, projectId: other.id },
    )
    await assert.rejects(
      call(api.store, 'linkProof', { ...op, decisionId: second.id }, { ...who, projectId: other.id }),
      { status: 409 },
    )
    await assert.rejects(write('linkProof', { ...op, decisionId: second.id }), { status: 409 })
    await assert.rejects(write('linkProof', { ...op, revision: 2 }), { status: 409 })
    const unrelated = await action('import', { ruleId: proof.ruleId, report: sample(false) })
    for (const extra of [
      { runRevision: 999 },
      { ruleId: 'incorreta' },
      { ruleRevision: 'a'.repeat(64) },
      { caseRevision: 999 },
      { caseId: 'invalido' },
      { runId: unrelated.id, runRevision: unrelated.started },
    ])
      await assert.rejects(write('linkProof', { ...op, proof: { ...proof, ...extra } }), { status: 409 })
    await assert.rejects(write('linkProof', { ...op, proof: { ...proof, status: 'passed' } }), {
      status: 400,
    })
    assert.equal((await admin.query('SELECT * FROM brain_proofs')).rowCount, 0)
    const link = await write('linkProof', op)
    assert.deepEqual(await write('linkProof', op), link)
    await assert.rejects(write('linkProof', { ...op, key: 'outra' }), { status: 409 })
    await assert.rejects(admin.query('DELETE FROM brain_proofs'), /imutável/)
    await action('import', { ruleId: proof.ruleId, report: sample() })
    await assert.rejects(write('decide', { key: 'avançou', text: 'Revisão antiga', proof }), { status: 409 })
    assert.equal((await state()).analysis[0].status, 'open')
    assert.equal((await admin.query('SELECT * FROM brain_proofs')).rowCount, 1)
    assert.equal((await admin.query('SELECT * FROM brain_decisions')).rowCount, 2)
  },
)

test('#4 · MCP aceita a prova da sucessora sem transferir a ocorrência anterior', pgOnly, async (t) => {
  const { action, write, proof } = await evidence(t)
  await action('regression', { action: 'protect', issueId: proof.caseId })
  const { id: ruleId } = await action('rule', { ...rule, supersedes: proof.ruleId })
  await action('decide', { ruleId, status: 'approved' })
  const run = await action('import', { ruleId, report: sample(false) })
  const next = { ...proof, ruleId, runId: run.id, runRevision: run.started }
  const payload = { key: 'revisao', text: 'Preservar o contrato aprovado', proof: next }
  await assert.rejects(write('decide', payload), /incompatível/)
  await action('regression', {
    action: 'equivalent',
    lastRun: proof.runId,
    runId: run.id,
    issueId: proof.caseId,
    reason: 'O contrato da regra foi preservado',
  })
  assert.ok((await write('decide', payload)).id)
  await assert.rejects(
    write('decide', { ...payload, key: 'ocorrencia', proof: { ...proof, ruleId } }),
    /incompatível/,
  )
})
