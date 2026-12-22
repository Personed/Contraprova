import { currentJob } from '../checks.mjs'
import { id, integer, line, log, requireThat as check } from '../common.mjs'
import { contractOf, historicalEvidence } from '../evidence.mjs'
import { isCommit } from '../../lib/inspection.mjs'
import { analyze, indices } from '../../lib/matrix.mjs'
import { enqueue } from '../jobs.mjs'
import { lockedTask } from './locks.mjs'
import { attach } from './proofs.mjs'

const format = 'counter/handoff/1'
const prefix = 'counter://handoff/v1/'
const unavailable = 'Transferência indisponível.'
const scope = (p, agent) => [p.w, p.id, agent].join('/')
const sourceError = 'Vincule à decisão uma única ocorrência aberta, completa e medida pelo executor.'

// A referência vem da decisão da tarefa reservada. O cliente não fornece commits, código ou veredito.
async function decisionProof({ rows }, decisionId, taskId) {
  const links = await rows(
    `SELECT DISTINCT b.rule_id AS "ruleId", b.rule_revision AS "ruleRevision", b.run_id AS "runId",
            b.run_revision AS "runRevision", b.case_id AS "caseId", b.case_revision AS "caseRevision"
       FROM brain_proofs b
       LEFT JOIN brain_checkpoints c ON c.workspace_id=b.workspace_id AND c.project_id=b.project_id
         AND c.id=b.checkpoint_id
       WHERE b.workspace_id=$1 AND b.project_id=$2 AND b.decision_id=$3 AND b.case_id IS NOT NULL
         AND (b.checkpoint_id IS NULL OR c.task_id=$4)
         AND NOT EXISTS (SELECT 1 FROM brain_decisions d
           WHERE d.workspace_id=$1 AND d.project_id=$2 AND d.supersedes_id=$3)
       LIMIT 2`,
    [decisionId, taskId],
  )
  if (links.length !== 1) return null
  const [proof] = links
  return { ...proof, runRevision: Number(proof.runRevision), caseRevision: Number(proof.caseRevision) }
}

// Não confiar no resumo. Todo subconjunto próprio do mínimo tem de ter passado.
async function minimum({ db, project: p }, proof) {
  if (!proof) return null
  const issue = await db.get('finding', p.id, proof.caseId)
  const rule = await db.get('rule', p.id, proof.ruleId)
  if (
    issue?.status !== 'open' ||
    issue.id !== proof.caseId ||
    issue.sequence !== proof.caseRevision ||
    issue.lastRun !== proof.runId ||
    rule?.status !== 'approved' ||
    rule.id !== proof.ruleId
  )
    return null
  const { failure } = (await historicalEvidence(db, p, issue, rule)) ?? {}
  if (
    failure?.source !== 'worker' ||
    failure.started !== proof.runRevision ||
    failure.scope.contract !== proof.ruleRevision ||
    !failure.scope.adapter
  )
    return null
  const { report } = failure
  const [mask] = analyze(report).minimal
  const job = await db.get('job', p.id, failure.job)
  if (!mask || job.checks?.group || job.heads.some((h) => h.members)) return null
  const heads = indices(mask).map((i) => job.heads[i])
  const commits = [job.base, ...heads.map((h) => h.sha)]
  if (!commits.every(isCommit)) return null
  const repeat = report.repeat ?? 1
  return {
    commits,
    heads,
    repeat,
    states: 2 ** heads.length,
    sourceJob: job.id,
    adapter: failure.scope.adapter,
    expiresAt: issue.incident?.expiresAt,
  }
}

async function checkpoint(ctx, item, author, generation, status) {
  const { taskId, decisionId, proof, generation: next, version } = item
  const summary = JSON.stringify({
    format,
    from: item.from,
    to: item.to,
    generation: next,
    status,
    commits: item.commits,
    ruleRevision: proof.ruleRevision,
    budget: item.budget,
    expiresAt: item.expiresAt,
  })
  const checkpointId = id()
  await ctx.rows(
    `INSERT INTO brain_checkpoints
       (workspace_id,project_id,id,task_id,decision_id,revision,author,generation,progress,summary)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [checkpointId, taskId, decisionId, version, author, generation, item.progress, summary],
  )
  await attach(ctx, proof, decisionId, checkpointId)
  return checkpointId
}

export function handoffs(ctx) {
  const { db, project: p, one, rows, agent } = ctx
  const recipient = (name) => db.get('mcpAgent', p.w + '/' + p.id, name)

  async function current(uri, name = agent) {
    if (typeof uri !== 'string' || !/^counter:\/\/handoff\/v1\/[a-f0-9]{24}$/.test(uri)) return null
    const item = await db.get('caseTransfer', scope(p, name), uri.slice(prefix.length))
    if (!item || item.to !== name || prefix + item.id !== uri) return null
    const token = await recipient(name)
    if (token?.access !== 'handoff' || token.id !== item.recipient) return null
    const lock = await one(
      `SELECT 1 FROM brain_locks l JOIN brain_tasks t ON t.workspace_id=l.workspace_id
         AND t.project_id=l.project_id AND t.id=l.task_id
       WHERE l.workspace_id=$1 AND l.project_id=$2 AND l.task_id=$3 AND l.holder=$4
         AND l.generation=$5 AND t.version=$6 AND t.status='in_progress'
         AND least(l.expires_at,$7::timestamptz,$8::timestamptz)>clock_timestamp()`,
      [item.taskId, name, item.generation, item.version, item.expiresAt, token.expiresAt],
    )
    if (!lock) return null
    const proof = await decisionProof(ctx, item.decisionId, item.taskId)
    if (!proof || Object.keys(proof).some((field) => proof[field] !== item.proof[field])) return null
    const plan = await minimum(ctx, proof)
    if (
      !plan ||
      plan.adapter !== item.adapter ||
      plan.repeat !== item.budget.repeat ||
      JSON.stringify(plan.commits) !== JSON.stringify(item.commits)
    )
      return null
    return { item, plan }
  }

  function transferCase(input) {
    return ctx.command(
      'transferCase',
      input,
      ['taskId', 'generation', 'version', 'to', 'maxMeasurements', 'ttlSeconds'],
      async (data) => {
        const task = await lockedTask(ctx, data)
        const to = line(data.to, 64)
        check(to !== agent && to === data.to, 'Escolha outro agente.')
        const ttl = integer(data.ttlSeconds, 1, 3600)
        const maxMeasurements = integer(data.maxMeasurements, 1, 160)
        const target = await recipient(to)
        check(
          target?.access === 'handoff' && Date.parse(target.expiresAt) > (await db.clock()).getTime(),
          'Destinatário indisponível.',
          404,
        )
        const proof = await decisionProof(ctx, task.decisionId, data.taskId)
        const plan = await minimum(ctx, proof)
        check(plan, sourceError, 409)
        check(
          plan.states * plan.repeat <= maxMeasurements,
          'Orçamento insuficiente para o mínimo completo.',
          409,
        )
        const lock = await one(
          `UPDATE brain_locks SET holder=$6,generation=generation+1,
             expires_at=least(expires_at,clock_timestamp()+$7 * interval '1 second',$8::timestamptz,$9::timestamptz)
           WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND holder=$4 AND generation=$5
             AND expires_at>clock_timestamp() RETURNING generation,expires_at`,
          [
            data.taskId,
            agent,
            task.generation,
            to,
            ttl,
            target.expiresAt,
            plan.expiresAt ?? target.expiresAt,
          ],
        )
        check(lock && lock.expires_at > (await db.clock()), 'Reserva expirada.', 409)
        const updated = await one(
          `UPDATE brain_tasks SET version=version+1 WHERE workspace_id=$1 AND project_id=$2 AND id=$3
            AND version=$4 RETURNING version,progress`,
          [data.taskId, task.version],
        )
        check(updated, 'Reserva alterada.', 409)
        const item = {
          id: id(),
          from: agent,
          to,
          recipient: target.id,
          taskId: data.taskId,
          decisionId: task.decisionId,
          generation: lock.generation,
          ...updated,
          expiresAt: lock.expires_at.toISOString(),
          proof,
          commits: plan.commits,
          adapter: plan.adapter,
          budget: { maxMeasurements, states: plan.states, repeat: plan.repeat },
        }
        const checkpointId = await checkpoint(ctx, item, agent, task.generation, 'ready')
        // A expiração não depende da limpeza. O checkpoint e a auditoria são históricos.
        await rows(
          `DELETE FROM cp_items WHERE kind='caseTransfer' AND scope=$1||'/'||$2||'/'||$3
          AND stamp<=extract(epoch FROM clock_timestamp())*1000`,
          [to],
        )
        await db.put('caseTransfer', scope(p, to), item.id, item, lock.expires_at.getTime())
        return {
          taskId: data.taskId,
          generation: item.generation,
          version: item.version,
          holder: to,
          expiresAt: item.expiresAt,
          checkpointId,
          uri: prefix + item.id,
        }
      },
      async (receipt) => check(await current(receipt.uri, receipt.holder), unavailable, 409),
    )
  }

  // Projeção fechada. Nunca enviar texto livre, entrada, leituras ou IDs do cliente.
  async function view(item) {
    const job = item.jobId && (await db.get('job', p.id, item.jobId))
    const status = job ? (job.handoff?.verdict ?? job.status) : 'ready'
    const busy = ['waiting', 'running'].includes(status)
    return {
      format,
      commits: item.commits,
      ruleRevision: item.proof.ruleRevision,
      expiresAt: item.expiresAt,
      budget: { ...item.budget, remainingRuns: item.jobId ? 0 : 1 },
      status,
      nextSteps: !item.jobId ? ['reproduce_case_v1'] : busy ? ['resources/read'] : ['release_case_v1'],
    }
  }

  async function listCases() {
    const candidates = await rows(
      `SELECT id FROM cp_items WHERE kind='caseTransfer' AND scope=$1||'/'||$2||'/'||$3
         AND stamp>extract(epoch FROM clock_timestamp())*1000 ORDER BY stamp,id`,
      [agent],
    )
    const resources = []
    for (const { id } of candidates) {
      const uri = prefix + id
      if (await current(uri)) resources.push({ uri, name: 'Caso mínimo v1', mimeType: 'application/json' })
    }
    return resources
  }

  async function readCase(uri) {
    const record = await current(uri)
    return record && view(record.item)
  }

  async function reproduceCase({ uri }) {
    const record = await current(uri)
    check(record, unavailable, 404)
    const { item, plan } = record
    if (!item.jobId) {
      check(p.workerHash, 'Executor indisponível.', 409)
      const job = await enqueue(
        db,
        p,
        agent,
        {
          base: plan.commits[0],
          heads: plan.heads,
          handoff: { uri, agent, adapter: plan.adapter, repeat: plan.repeat },
        },
        [item.proof.ruleId],
      )
      item.jobId = job.id
      await db.put('caseTransfer', scope(p, agent), item.id, item, Date.parse(item.expiresAt))
    }
    return view(item)
  }

  async function releaseCase({ uri }) {
    const record = await current(uri)
    check(record, unavailable, 404)
    const { item } = record
    const { status } = await view(item)
    check(!['running', 'waiting'].includes(status), 'Aguarde a reprodução.', 409)
    const lock = await one(
      `UPDATE brain_locks SET holder=NULL,expires_at=NULL WHERE workspace_id=$1 AND project_id=$2
         AND task_id=$3 AND generation=$4 AND holder=$5 AND expires_at>clock_timestamp() RETURNING generation`,
      [item.taskId, item.generation, agent],
    )
    check(lock, unavailable, 404)
    const task = await one(
      `UPDATE brain_tasks SET status='todo',version=version+1 WHERE workspace_id=$1 AND project_id=$2
         AND id=$3 AND version=$4 RETURNING version`,
      [item.taskId, item.version],
    )
    check(task, unavailable, 404)
    await checkpoint(ctx, { ...item, ...task }, agent, item.generation, status)
    await db.remove('caseTransfer', scope(p, agent), item.id)
    await log(db, p.w, agent, 'brain.releaseCase', item.taskId + '/' + item.generation)
    return { status: 'released' }
  }

  async function proposalSource(uri) {
    const record = await current(uri)
    if (!record?.item.jobId) return
    const job = await db.get('job', p.id, record.item.jobId)
    if (job?.handoff?.verdict !== 'reproduced' || job.handoff.uri !== uri || job.handoff.agent !== agent)
      return
    const original = await db.get('job', p.id, record.plan.sourceJob)
    if (await currentJob(db, p, original)) return record
  }

  async function validJob(job) {
    const record = await current(job.handoff.uri)
    return (
      record &&
      record.item.jobId === job.id &&
      record.plan.adapter === job.handoff.adapter &&
      job.rules.length === 1 &&
      job.request.length === 1 &&
      contractOf(job.request[0]) === record.item.proof.ruleRevision &&
      record.plan.repeat === job.handoff.repeat &&
      record.item.proof.ruleId === job.rules[0] &&
      record.plan.commits[0] === job.base &&
      JSON.stringify(record.plan.heads) === JSON.stringify(job.heads)
    )
  }

  return ctx.role === 'handoff'
    ? { listCases, readCase, reproduceCase, releaseCase, validJob, proposalSource }
    : { transferCase }
}
