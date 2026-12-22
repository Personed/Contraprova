import { inspectReport, reference } from '../lib/inspection.mjs'
import { batchOf, currentJob } from './checks.mjs'
import { requireThat as check } from './common.mjs'

// A PR aponta para a regra destacada em details_url. Nunca substituir por
// uma execução anterior enquanto a geração atual estiver em andamento.
export async function resolveRun(db, p, value) {
  const ref = reference(value)
  check(ref, 'Referência de execução inválida.')
  let runId = ref.id
  if (ref.kind === 'case') runId = (await db.get('finding', p.id, ref.id))?.lastRun
  if (ref.kind === 'sha') {
    const { total, items } = await db.page('run', p.id, 1, null, { revision: ref.id, exact: true })
    check(total <= 1, 'Commit presente em várias execuções. Use o ID da execução.', 409)
    runId = items[0]?.id
  }
  if (ref.kind === 'pr') {
    const batch = await batchOf(db, p, ref.id)
    check(batch && !batch.group, 'PR sem Check ativo.', 404)
    const job = batch.jobId && (await db.get('job', p.id, batch.jobId))
    check(
      job?.runs?.length && (await currentJob(db, p, job)),
      'O Check ainda não tem uma medição válida.',
      409,
    )
    runId = job.highlight ?? job.runs[0]
  }
  const row = runId && (await db.get('run', p.id, runId))
  check(row, 'Execução inexistente.', 404)
  return row
}

export async function inspectRun(db, p, row) {
  const job = row.job && (await db.get('job', p.id, row.job))
  const attached = job?.runs?.includes(row.id) && job.checks
  const occurrence = await db.get('occurrence', p.id, row.id)
  const revision = {
    project: p.id,
    run: row.id,
    number: row.started ?? null,
    at: row.at,
    case: occurrence?.issueId ?? null,
    rule: row.ruleId ?? null,
    ruleRevision: row.scope?.contract ?? row.report.ruleRevision ?? null,
    pr: row.pr ?? null,
    check: attached?.checkId ?? null,
    group: attached?.group?.sha ?? null,
  }
  let freshness = 'recorded'
  if (attached) freshness = (await currentJob(db, p, job)) ? 'current' : 'stale'
  else if (
    (row.job && !job) ||
    job?.invalidated ||
    (row.ruleId && (await db.get('rule', p.id, row.ruleId))?.status !== 'approved')
  )
    freshness = 'stale'
  return inspectReport(row.report, { revision, source: row.source, freshness })
}
