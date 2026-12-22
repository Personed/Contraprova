import { hash, line, log, may, requireThat as check } from './common.mjs'
import { ref } from './ref.mjs'
import { readReplay, replaySource } from './replay.mjs'
import { confirmsMigration, reduceMigration, validateReplay } from '../lib/replay.mjs'
import { analyzeDeliveries, deliveryFormat } from '../lib/deliveries.mjs'
import { analyze } from '../lib/matrix.mjs'

const causes = {
  duplicate_write: 'Escrita duplicada',
  stale_webhook: 'Webhook fora de ordem',
  missing_column: 'Coluna ausente',
  mismatch: 'Valores divergentes',
  irreversible: 'Reversão com perda',
}

function confirmed(job) {
  return (
    job?.replay &&
    job.receipt &&
    !job.invalidated &&
    job.finished &&
    job.status === 'failed' &&
    job.replayResult?.repetitions === 2
  )
}

// Somente estímulos. O adaptador do projeto tem de medir o desvio em cada checkout.
// Não persistir os efeitos da simulação, valores de células ou a resposta esperada.
function example(source, result) {
  const { plan, revision } = source
  const input = { format: 'counter/incident-case/1', revision }
  const invalid = 'A divergência não foi confirmada pela fonte autorizada.'
  if (plan.format === deliveryFormat) {
    const { reduction, seed, firstDivergence } = analyzeDeliveries(plan)
    check(reduction && firstDivergence.reason === result.firstDivergence?.reason, invalid, 409)
    const steps = reduction.sequence.map(({ effect, ...step }) => step)
    return { cause: firstDivergence.reason, input: { ...input, seed, steps } }
  }
  check(confirmsMigration(plan, result), invalid, 409)
  const smaller = reduceMigration(plan)
  check(
    !smaller || (result.reduced && confirmsMigration(smaller.plan, result.reduced)),
    'Atualize o executor e repita o ensaio para confirmar a migração reduzida.',
    409,
  )
  const { table, column } = plan.probe
  const steps = validateReplay(smaller?.plan ?? plan).changes.map((ops) =>
    ops.map(({ op, table, column, to }) => (to ? [op, table, column, to] : [op, table, column])),
  )
  return {
    cause: result.probe === 'match' ? 'irreversible' : result.probe,
    originalSteps: validateReplay(plan).changes.flat().length,
    confirmedSteps: steps.flat().length,
    input: { ...input, probe: { table, column }, steps },
  }
}

export async function proposeIncident(db, ctx, p, b, env, createRule) {
  may(ctx, 'owner')
  const job = await db.get('job', p.id, line(b.jobId, 24, 24))
  check(job?.replay && job.p === p.id && job.w === p.w, 'Reprodução não encontrada.', 404)
  check(
    confirmed(job) && job.replay.revision === b.revision,
    'Confirme a falha duas vezes nesta versão.',
    409,
  )
  const source = await readReplay(db, p, job, env)
  check(source, 'A fonte expirou ou foi descartada.', 409)
  const broken = ref(b.broken ?? source.deploy)
  check(!source.deploy || source.deploy === broken, 'O commit difere do deploy observado.', 409)
  const prior = await db.get('incidentRule', p.id, job.id)
  if (prior) {
    check(prior.broken === broken, 'Esta reprodução já está vinculada a outro commit.', 409)
    return db.get('rule', p.id, prior.id)
  }

  const { cause, input, originalSteps, confirmedSteps } = example(source, job.replayResult)
  const origin = await db.get('incident', p.w + '/' + p.id, source.incident)
  const incident = {
    id: source.incident,
    provider: origin.source,
    sourceId: source.id,
    jobId: job.id,
    revision: source.revision,
    kind: source.kind,
    observedAt: source.clock,
    expiresAt: source.expiresAt,
    elapsedMs: Math.max(0, Date.parse(job.finished) - Date.parse(source.clock)),
    deploy: source.deploy,
    broken,
    cause,
    ...(originalSteps && { originalSteps, confirmedSteps }),
  }
  const rule = await createRule(
    db,
    p,
    ctx.actor,
    {
      name: causes[cause] + ' · incidente ' + source.incident.slice(0, 10),
      description:
        'Verifique o adaptador do projeto antes de aprovar. Ele deve medir os desvios do caso em cada revisão e devolver zero quando o comportamento estiver correto.',
      input,
      unit: 'desvios',
      expected: 0,
    },
    { incident, source: 'Reprodução de incidente' },
  )
  await db.put('incidentRule', p.id, job.id, { id: rule.id, broken })
  await log(db, p.w, ctx.actor, 'Vinculou reprodução à regra', job.id + ' · ' + rule.id)
  return rule
}

export async function incidentActive(db, p, link) {
  const job = await db.get('job', p.id, link.jobId)
  if (!confirmed(job) || job.replay.id !== link.sourceId) return false
  const source = await replaySource(db, p, job)
  return Boolean(
    source?.encrypted &&
    source.incident === link.id &&
    source.revision === link.revision &&
    source.expiresAt === link.expiresAt,
  )
}

// A ordem é a do agendamento, mesmo quando dois executores terminam em ordem inversa.
export function incidentAttemptKey(ruleId, job) {
  return hash(JSON.stringify([ruleId, job.repoId, job.spec, job.base, job.heads[0].sha]))
}

export function incidentReadingValid(job, row, rule) {
  const { scope, report } = row
  return Boolean(
    job?.receipt &&
    !job.invalidated &&
    job.id === row.job &&
    job.p === scope.project &&
    job.started === row.started &&
    job.runs?.includes(row.id) &&
    job.rules?.includes(rule.id) &&
    job.repoId === scope.repo &&
    job.spec === scope.spec &&
    job.base === scope.base &&
    job.base === report.commits?.[0] &&
    job.heads?.length === 1 &&
    job.heads[0].sha === scope.participants[0].sha &&
    job.heads[0].sha === report.commits[1] &&
    scope.repeat === report.repeat &&
    scope.repeat >= 2,
  )
}

function singleFailure(row) {
  const scope = row?.scope
  if (row?.source !== 'worker' || !scope?.adapter || !(scope.repeat >= 2) || scope.participants.length !== 1)
    return null
  const [head] = scope.participants
  if (
    head.pr ||
    !head.sha ||
    head.parent !== scope.base ||
    head.sha === scope.base ||
    row.report.commits?.[1] !== head.sha ||
    !(row.report.rows.find((r) => r.mask === 1)?.value > 0)
  )
    return null
  return head.sha
}

// Um resultado atrasado de uma reserva anterior ao encerramento não é uma recaída.
export async function incidentOccurrence(db, p, rule, row) {
  const broken = singleFailure(row)
  if (
    !broken ||
    rule.status !== 'approved' ||
    !rule.reviewer ||
    !(await incidentActive(db, p, rule.incident))
  )
    return null
  const last = await db.get('incidentFinding', p.id, rule.id)
  const previous = last && (await db.get('finding', p.id, last.id))
  const reopened = previous?.status === 'resolved'
  if (reopened) {
    if (
      !(row.started > previous.resolution.closedSequence) ||
      row.scope.base !== previous.resolution.incident.fixed
    )
      return null
  } else if (broken !== (previous?.incident.broken ?? rule.incident.broken)) return null
  return {
    protectedBy: rule.id,
    incident: { ...rule.incident, broken },
    ...(reopened && { reopenedFrom: previous.id }),
  }
}

export async function incidentStatus(db, p, issue, rule) {
  if (
    rule?.status !== 'approved' ||
    !rule.reviewer ||
    rule.incident?.jobId !== issue.incident.jobId ||
    rule.id !== issue.protectedBy
  )
    return 'rule_mismatch'
  if (!(await incidentActive(db, p, issue.incident))) return 'incident_source'
  const failure = await db.get('run', p.id, issue.lastRun)
  if (
    singleFailure(failure) !== issue.incident.broken ||
    failure.ruleId !== rule.id ||
    analyze(failure.report).comparison !== 'regression'
  )
    return 'incident_unconfirmed'
  const job = await db.get('job', p.id, failure.job)
  if (!incidentReadingValid(job, failure, rule) || job.status !== 'failed')
    return 'incident_unconfirmed'
  return null
}
