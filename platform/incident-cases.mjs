// A simulação identifica o cenário. Só a medição do adaptador em dois commits
// reais pode demonstrar uma correção. Todas as transições usam a transação do projeto.
import { hash, id, line, log, may, now, requireThat as check } from './common.mjs'
import { contractOf, matchesRule, nextSequence, closeCase } from './evidence.mjs'
import { createRule, reportOf } from './projects.mjs'
import { readReplay } from './replay.mjs'
import { incidentScenario } from './incident-scenario.mjs'
import { canonical } from '../lib/measurement.mjs'
import { ref } from './ref.mjs'

const same = (a, b) => canonical(a) === canonical(b)
const pending = (j) => ['waiting', 'running'].includes(j?.status)
const repo = (p) => p.github?.repoId ?? null

async function save(db, p, c) {
  await db.put('open', p.id, c.key, c)
  return db.put('finding', p.id, c.id, c)
}

async function origin(db, p, jobId, revision, env) {
  const job = await db.get('job', p.id, jobId)
  check(
    job?.replay?.revision === revision &&
      job?.status === 'failed' &&
      job.receipt &&
      !job.invalidated &&
      job.replay.image &&
      job.finished,
    'Exige uma reprodução com divergência confirmada.',
    409,
  )
  const source = await readReplay(db, p, job, env)
  check(source && source.revision === revision, 'Fonte obrigatória descartada ou expirada.', 409)
  const scenario = incidentScenario(source.plan, job.replayResult)
  return { job, source, scenario }
}
async function promote(db, ctx, p, b, env) {
  check(b.confirmed === true, 'Confirme a retenção do caso mínimo.')
  const jobId = line(b.jobId, 24, 24),
    revision = line(b.revision, 64, 64),
    broken = ref(b.broken)
  const used = await db.get('incidentPromotion', p.id, jobId)
  if (used) {
    check(used.revision === revision && used.broken === broken, 'Esta reprodução já foi vinculada.', 409)
    return db.get('finding', p.id, used.id)
  }
  const { job, source, scenario } = await origin(db, p, jobId, revision, env)
  check(
    !source.deploy || source.deploy === broken,
    'A revisão precisa corresponder ao deploy do incidente.',
    409,
  )
  const incident = await db.get('incident', p.w + '/' + p.id, source.incident)
  const spec = hash(p.spec || '')
  const key = hash(canonical(['incident', source.incident, repo(p), spec, broken, scenario]))
  const pointer = await db.get('incidentIndex', p.id, key)
  const previous = pointer && (await db.get('finding', p.id, pointer.id))
  if (previous) {
    check(
      job.started > (previous.closedSequence ?? previous.sequence),
      'Reproduza após a última decisão.',
      409,
    )
    const other = previous.pair && (await db.get('job', p.id, previous.pair.jobId))
    check(!pending(other), 'Aguarde ou cancele a medição pendente.', 409)
    await db.put('incidentHistory', p.id, previous.id + '/' + previous.sequence, previous)
  }
  const caseId = previous?.id ?? id()
  const title = 'Incidente ' + source.incident.slice(0, 10) + ' · ' + scenario.reason
  let rule = previous && (await db.get('rule', p.id, previous.ruleId))
  if (!rule || rule.status === 'archived') {
    rule = await createRule(
      db,
      p,
      ctx.actor,
      {
        name: title,
        unit: 'resultado',
        input: scenario.input,
        expected: scenario.expected,
        contract: { version: 2, type: 'json' },
        description:
          'Caso mínimo do incidente ' +
          source.incident.slice(0, 10) +
          '. Confira o adaptador, os passos e a referência antes de aprovar. A regra permanece após a expiração da fonte.',
      },
      { source: 'Incidente reproduzido', incidentCase: caseId },
    )
  }
  const last = now()
  const c = {
    id: caseId,
    key,
    title,
    opened: previous?.opened ?? last,
    last,
    lastRun: null,
    status: 'open',
    sequence: await nextSequence(db, p.id),
    ruleId: rule.id,
    protectedBy: rule.id,
    requiredSource: 'worker',
    minRepeat: 2,
    minimal: [
      scenario.input.kind === 'migration'
        ? 'Uma linha · ' + scenario.input.steps.length + ' operações'
        : scenario.input.steps.length + ' etapas',
    ],
    pending: [],
    previousResolution: previous?.resolution ?? previous?.previousResolution,
    incidentCase: {
      incidentId: source.incident,
      provider: incident.source,
      sourceId: source.id,
      sourceJob: job.id,
      revision,
      ruleRevision: rule.ruleRevision,
      kind: source.kind,
      format: source.plan.format,
      image: job.replay.image,
      expiresAt: source.expiresAt,
      incidentExpiresAt: incident.expiresAt,
      observedAt: source.clock,
      reproducedAt: job.finished,
      timeToReproduceMs: Math.max(0, Date.parse(job.finished) - Date.parse(source.clock)),
      broken,
      repo: repo(p),
      spec,
      reason: scenario.reason,
      observed: scenario.observed,
    },
  }
  await db.put('incidentIndex', p.id, key, { id: c.id })
  await db.put('incidentPromotion', p.id, job.id, { id: c.id, revision, broken })
  await log(
    db,
    p.w,
    ctx.actor,
    previous?.status === 'resolved' ? 'Reabriu incidente reproduzido' : 'Vinculou incidente à regra',
    c.id + ' · ' + job.id + ' · ' + rule.id,
  )
  return save(db, p, c)
}

async function reviewed(db, p, c, env) {
  const meta = c.incidentCase
  const rule = await db.get('rule', p.id, c.ruleId)
  check(
    rule?.status === 'approved' &&
      rule.reviewer &&
      rule.reviewed &&
      rule.incidentCase === c.id &&
      rule.id === c.protectedBy &&
      rule.ruleRevision === meta.ruleRevision &&
      contractOf(rule) === meta.ruleRevision,
    'O titular precisa aprovar a versão da regra deste caso.',
    409,
  )
  check(meta.repo === repo(p) && meta.spec === hash(p.spec || ''), 'O escopo do projeto mudou.', 409)
  const { job, source, scenario } = await origin(db, p, meta.sourceJob, meta.revision, env)
  check(
    source.id === meta.sourceId &&
      source.incident === meta.incidentId &&
      job.replay.image === meta.image &&
      same(scenario.input, rule.input) &&
      same(scenario.expected, rule.expected) &&
      same(scenario.observed, meta.observed),
    'O cenário confirmado mudou.',
    409,
  )
  return rule
}

export async function proofContext(db, p, job, env) {
  const proof = job.incidentProof
  const c = await db.get('finding', p.id, proof.issueId)
  const m = c?.incidentCase
  check(
    m &&
      c.status === 'open' &&
      c.sequence === proof.sequence &&
      job.started > c.sequence &&
      c.pair?.jobId === job.id &&
      job.p === p.id &&
      job.w === p.w &&
      job.repoId === m.repo &&
      job.spec === m.spec &&
      proof.sourceId === m.sourceId &&
      proof.revision === m.revision &&
      job.base === m.broken &&
      job.heads.length === 1 &&
      job.heads[0].sha === c.pair.fix &&
      c.pair.fix !== m.broken &&
      job.rules.length === 1 &&
      job.rules[0] === c.ruleId &&
      job.coverage.mode === 'exhaustive' &&
      !job.partition &&
      !job.invalidated,
    'A prova não pertence à versão ativa do caso.',
    409,
  )
  const rule = await reviewed(db, p, c, env)
  check(
    job.request.length === 1 && contractOf(job.request[0]) === rule.ruleRevision,
    'Regra da reserva divergente.',
    409,
  )
  return { c, rule }
}

function validValue(value, reference) {
  if (value === null) return true
  if (!value || Array.isArray(value) || Object.keys(value).length !== 1) return false
  if (reference.writes)
    return (
      Array.isArray(value.writes) &&
      value.writes.length === reference.writes.length &&
      value.writes.every((v) => v === 'applied' || v === 'ignored')
    )
  if (reference.probe) return ['match', 'missing_column', 'mismatch'].includes(value.probe)
  return typeof value.restored === 'boolean'
}

// O veredito da matriz inteira seria "base divergente". Para o par, exigir
// exatamente a divergência reduzida na base e todos os efeitos corretos no destino.
export function judgePair({ c, rule }, report) {
  const m = c.incidentCase
  check(
    matchesRule(report, rule) && same(report.commits, [m.broken, c.pair.fix]),
    'Revisões ou regra divergentes.',
    409,
  )
  check(
    report.repeat >= 2 &&
      !report.sequences &&
      report.rows.length === 2 &&
      report.rows.every((r) => validValue(r.value, rule.expected) && r.error !== 'not_selected'),
    'São necessárias duas medições completas por revisão com efeitos válidos.',
    422,
  )
  const before = report.rows.find((r) => r.mask === 0).value
  const after = report.rows.find((r) => r.mask === 1).value
  if (before === null || after === null)
    return {
      status: 'incomplete',
      reason: 'incomplete',
      note: 'Medição incompleta ou instável. Repita as duas revisões.',
    }
  if (!same(before, m.observed))
    return {
      status: 'incomplete',
      reason: 'defect_missing',
      note: 'O defeito não foi reproduzido na revisão indicada.',
    }
  if (!same(after, rule.expected))
    return { status: 'failed', reason: 'invalid_fix', note: 'A correção ainda diverge da regra aprovada.' }
  return {
    status: 'passed',
    reason: 'confirmed',
    note: 'Defeito reproduzido e correção confirmada nas duas revisões.',
  }
}

export async function savePair(db, p, context, run) {
  const { c } = context
  c.lastRun = run.id
  c.last = run.at
  await save(db, p, c)
}

async function resolve(db, ctx, p, c, b, env) {
  check(c.pair && b.jobId === c.pair.jobId, 'Escolha a prova atual.', 409)
  const job = await db.get('job', p.id, b.jobId)
  check(
    job?.status === 'passed' && job.receipt && job.runs?.length === 1 && job.runs[0] === c.lastRun,
    'A prova do executor está ausente ou incompleta.',
    409,
  )
  const context = await proofContext(db, p, job, env)
  const run = await db.get('run', p.id, c.lastRun)
  const scope = run?.scope
  check(
    run?.job === job.id &&
      run.source === 'worker' &&
      run.started === job.started &&
      run.ruleId === c.ruleId &&
      scope?.project === p.id &&
      scope.repo === job.repoId &&
      scope.spec === job.spec &&
      scope.base === job.base &&
      scope.participants?.length === 1 &&
      scope.participants[0].sha === c.pair.fix &&
      scope.repeat === run.report?.repeat &&
      /^[0-9a-f]{64}$/.test(scope.adapter) &&
      scope.contract === c.incidentCase.ruleRevision &&
      run.coverage?.mode === 'exhaustive' &&
      judgePair(context, reportOf(run.report)).status === 'passed',
    'A evidência não confirma a correção.',
    409,
  )
  c.status = 'resolved'
  c.closedSequence = await nextSequence(db, p.id)
  return closeCase(db, ctx, p, c, {
    action: 'incident-proof',
    ruleId: c.ruleId,
    source: 'worker',
    jobId: job.id,
    runId: run.id,
    revision: c.incidentCase.revision,
    sourceJob: c.incidentCase.sourceJob,
    broken: job.base,
    fix: c.pair.fix,
    adapter: run.scope.adapter,
  })
}

export async function incidentCaseAction(db, ctx, p, b, env, enqueue) {
  may(ctx, 'owner')
  if (b.action === 'promote') return promote(db, ctx, p, b, env)
  const c = await db.get('finding', p.id, line(b.issueId, 24, 24))
  check(
    c?.incidentCase && c.status === 'open' && c.sequence === b.sequence,
    'Caso desatualizado ou fechado.',
    409,
  )
  if (b.action === 'resolve') return resolve(db, ctx, p, c, b, env)
  check(b.action === 'verify', 'Ação desconhecida.')
  const fix = ref(b.fix),
    meta = c.incidentCase
  check(
    fix !== meta.broken && fix.length === meta.broken.length,
    'Informe uma correção distinta no mesmo repositório.',
    409,
  )
  check(p.workerHash, 'Conecte um executor.', 409)
  check(typeof b.requestId === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(b.requestId), 'Pedido inválido.')
  const key = hash(b.requestId)
  const fingerprint = hash(JSON.stringify(['incident-proof', p.id, c.id, c.sequence, fix]))
  const prior = await db.get('jobRequest', p.id, key)
  if (prior) {
    check(prior.fingerprint === fingerprint, 'Pedido já usado para outro ensaio.', 409)
    return { id: prior.id, reused: true }
  }
  await reviewed(db, p, c, env)
  check(
    !c.pair || !pending(await db.get('job', p.id, c.pair.jobId)),
    'Aguarde ou cancele a prova pendente.',
    409,
  )
  const job = await enqueue(
    db,
    p,
    ctx.actor,
    {
      base: meta.broken,
      heads: [{ sha: fix, agent: 'Correção de incidente' }],
      incidentProof: {
        issueId: c.id,
        sequence: c.sequence,
        sourceId: meta.sourceId,
        revision: meta.revision,
      },
    },
    [c.ruleId],
  )
  c.pair = { jobId: job.id, fix }
  c.lastRun = null
  c.last = job.at
  await save(db, p, c)
  await db.put('jobRequest', p.id, key, { id: job.id, fingerprint })
  return { id: job.id }
}
