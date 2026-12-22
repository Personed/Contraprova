import { profileTypes } from '../lib/profiles.mjs'
import { id, hash, token, now, requireThat as check, log, integer, line, charge, may } from './common.mjs'
import { judgeCheck, resultDescription, scopeDescription } from './check-results.mjs'
import { currentJob, releaseJob } from './checks.mjs'
import {
  executorOf,
  startPartition,
  acceptsExecutor,
  exhausted,
  reserveState,
  reservedState,
  collectState,
  updateProgress,
  addTiming,
} from './partitions.mjs'
import { nextSequence, matchesRule } from './evidence.mjs'
import { incidentAttemptKey } from './incident-rules.mjs'
import { readReplay, judgeReplay } from './replay.mjs'
import { record, reportOf, approved, readCoverage } from './projects.mjs'
import { planCoverage } from '../lib/coverage.mjs'
import { analyze } from '../lib/matrix.mjs'
import { ref } from './ref.mjs'
export { ref }
const leaseMs = 30 * 60 * 1000
export async function enqueue(db, p, actor, details, ruleIds = null) {
  const { heads, base } = details
  ref(base)
  check(Array.isArray(heads) && heads.length >= 1 && heads.length <= 5, 'Use de uma a cinco mudanças.')
  check(
    new Set([base, ...heads.map((h) => ref(h.sha))]).size === heads.length + 1,
    'Os commits devem ser distintos.',
  )
  const rules = (await approved(db, p)).filter((r) => !ruleIds || ruleIds.includes(r.id))
  check(rules.length, 'Aprove pelo menos uma regra para rodar.', 409)
  const coverage = details.checks?.coverage ?? planCoverage(heads.length, details.coverage, rules.length)
  if (details.preview || details.estimateId !== undefined) {
    const estimateId = hash(JSON.stringify([p.id, base, heads, rules.map((r) => r.id).sort(), coverage]))
    if (details.preview) return { coverage, estimateId }
    check(
      details.estimateId === estimateId,
      'A estimativa mudou. Confira novamente o plano antes de agendar.',
      409,
    )
  }
  await charge(db, await db.get('space', '', p.w))
  const job = {
    id: id(),
    p: p.id,
    w: p.w,
    actor,
    started: await nextSequence(db, p.id),
    repoId: p.github?.repoId ?? null,
    spec: hash(p.spec || ''),
    at: now(),
    status: 'waiting',
    attempts: 0,
    base,
    heads,
    coverage,
    checks: details.checks || null,
    ...(details.handoff && { handoff: details.handoff }),
    rules: rules.map((r) => r.id),
    request: rules.map(({ id, name, unit, input, expected, contract, ruleRevision }) => ({
      id,
      name,
      unit,
      input,
      expected,
      ...(contract && { contract, ruleRevision }),
    })),
  }
  await db.put('job', p.id, job.id, job)
  if (!job.checks && !job.handoff && heads.length === 1) {
    for (const rule of rules) {
      if (rule.incident)
        await db.put('incidentAttempt', p.id, incidentAttemptKey(rule.id, job), { id: job.id })
    }
  }
  await db.put('queue', p.id, job.id, { id: job.id })
  await log(db, p.w, actor, 'Enfileirou testes', job.id)
  return job
}
export async function schedule(db, p, ctx, b, preview = false) {
  may(ctx, 'owner')
  check(p.workerHash, 'Gere uma chave de executor primeiro.', 409)
  check(Array.isArray(b.heads) && b.heads.length <= 5, 'Informe os commits.')
  const heads = b.heads.map((h) => ({ sha: ref(h.sha), agent: line(h.agent || 'Manual', 85) }))
  const coverage = b.coverage === undefined ? p.coverage : readCoverage(b.coverage)
  // O registro e a cobrança pertencem à mesma transação. O mesmo pedido
  // pode ser reenviado mesmo se a resposta se perdeu depois do commit.
  let key, fingerprint
  if (!preview && b.requestId !== undefined) {
    check(
      typeof b.requestId === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(b.requestId),
      'Identificador de pedido inválido.',
    )
    key = hash(b.requestId)
    fingerprint = hash(
      JSON.stringify([b.base, heads, b.ruleId || null, b.coverage === undefined ? null : coverage]),
    )
    const existing = await db.get('jobRequest', p.id, key)
    if (existing) {
      check(existing.fingerprint === fingerprint, 'Identificador já usado para outro agendamento.', 409)
      const original = await db.get('job', p.id, existing.id)
      check(original, 'O trabalho anterior não está mais disponível.', 409)
      return { id: original.id, coverage: original.coverage, reused: true }
    }
  }
  const j = await enqueue(
    db,
    p,
    ctx.actor,
    { base: b.base, heads, coverage, preview, estimateId: b.estimateId },
    b.ruleId ? [b.ruleId] : null,
  )
  if (key) await db.put('jobRequest', p.id, key, { fingerprint, id: j.id })
  return preview ? j : { id: j.id, coverage: j.coverage }
}
export async function outcome(db, job, status, note) {
  job.status = status
  job.note = note
  job.finished = now()
  await releaseJob(db, job)
  await db.put('job', job.p, job.id, job)
  if (job.checks)
    await db.put('task', '', job.id, {
      id: job.id,
      w: job.w,
      p: job.p,
      type: 'publish',
      runId: job.highlight || job.runs?.[0],
      checks: job.checks,
      status,
      note,
      attempts: 0,
    })
}
export async function cancel(db, p, ctx, b) {
  may(ctx, 'owner')
  const j = await db.get('job', p.id, line(b.jobId, 24))
  check(j && ['waiting', 'running'].includes(j.status), 'Trabalho não está pendente.', 409)
  await outcome(db, j, 'canceled', 'Cancelado no painel.')
  await log(db, p.w, ctx.actor, 'Cancelou trabalho', j.id)
  return { ok: true }
}
export async function runnerProject(db, key) {
  const handle = await db.get('runner', '', hash(key || ''))
  check(handle, 'Chave de executor inválida.', 401)
  const p = await db.get('project', handle.w, handle.p)
  check(p?.workerHash === hash(key), 'Credencial expirada.', 403)
  return p
}
async function activeHandoff(db, p, job) {
  if (job.w !== p.w || job.p !== p.id || !(await db.tokenProject({ w: p.w, p: p.id }))) return false
  const receiver = await db.brain({
    workspaceId: p.w,
    projectId: p.id,
    agent: job.handoff.agent,
    role: 'handoff',
  })
  return receiver.validJob(job)
}

// O ensaio do destinatário é diagnóstico. Não criar outra ocorrência, prova ou Check.
async function finishHandoff(db, job, reports, receipt) {
  check(Array.isArray(reports) && reports.length === 1, 'Esperado um resultado.', 422)
  const report = reportOf(reports[0])
  const commits = [job.base, ...job.heads.map((head) => head.sha)]
  check(
    matchesRule(report, job.request[0]) &&
      JSON.stringify(report.commits) === JSON.stringify(commits) &&
      reports[0].adapter === job.handoff.adapter &&
      report.repeat === job.handoff.repeat,
    'Medição incompatível com a transferência.',
    409,
  )
  const result = analyze(report)
  const reproduced = result.minimal.includes((1 << job.heads.length) - 1)
  const uncertain = result.unknown.length || result.status === 'failed-base'
  job.handoff.verdict = uncertain ? 'inconclusive' : reproduced ? 'reproduced' : 'not_reproduced'
  job.receipt = receipt
  const status = uncertain ? 'incomplete' : result.status
  const note = uncertain
    ? 'Reprodução inconclusiva.'
    : reproduced
      ? 'Caso mínimo reproduzido.'
      : 'O mínimo não se repetiu.'
  await outcome(db, job, status, note)
  return { ok: true, status, note }
}

export async function runner(db, key, action, b, env = {}) {
  const p = await runnerProject(db, key)
  if (action === 'claim') {
    const executor = executorOf(b)
    const compatible = b.protocol === undefined || b.protocol === 1
    const status = !compatible ? 'incompatible' : b.protocol === undefined ? 'legacy' : 'ready'
    const seen = await db.get('workerStatus', p.id, 'last')
    if (seen?.status !== status || Date.now() - seen.at >= 30000)
      await db.put('workerStatus', p.id, 'last', { at: Date.now(), status })
    if (!compatible) return { idle: true, incompatible: true }
    const canReplay =
      b.protocol === 1 &&
      b.replay === 1 &&
      typeof b.replayImage === 'string' &&
      /^sha256:[0-9a-f]{64}$/.test(b.replayImage)
    let requiredImage = null
    // A transação do store serializa a seleção e a gravação da reserva entre réplicas.
    // Limite de limpeza por transação para não monopolizar o banco após uma interrupção.
    for (let cleaned = 0; cleaned < 32; cleaned++) {
      const at = Date.now()
      const item = await db.nextQueued(p.id, at, canReplay, requiredImage, b.deliveries === 1, b.handoff === 1)
      if (!item) {
        if (requiredImage) return { idle: true, incompatible: true, reason: 'replay_image' }
        break
      }
      const j = item.job
      // Só repetir a seleção se a primeira reserva exigir outra imagem. Manter
      // a posição e as tentativas dela e escolher o primeiro trabalho compatível.
      if (j.replay?.image && j.replay.image !== b.replayImage && !exhausted(j, at)) {
        requiredImage = b.replayImage
        continue
      }
      if (b.jobId !== undefined && b.jobId !== j.id) break
      if (exhausted(j, at)) {
        await outcome(db, j, 'error', 'Execução expirou três vezes.')
        continue
      }
      if (j.handoff && (j.attempts > 0 || !(await activeHandoff(db, p, j)))) {
        await outcome(db, j, 'canceled', 'Reserva de reprodução encerrada.')
        continue
      }
      let replay
      if (j.replay) {
        replay = await readReplay(db, p, j, env)
        if (!replay) {
          await outcome(db, j, 'canceled', 'Fonte indisponível.')
          continue
        }
        j.replay.image = b.replayImage
        replay.image = b.replayImage
      }
      // Na reserva por estado o próprio servidor escolhe os próximos vizinhos.
      const partitioning = !j.handoff && executor && j.coverage && j.status === 'waiting'
      if (
        (j.checks?.group && b.mergeGroup !== 1) ||
        (j.partition && !acceptsExecutor(j, executor)) ||
        (j.coverage && j.coverage.mode !== 'exhaustive' && b.coverage !== 1) ||
        (j.coverage?.expansionOrder && !j.partition && !partitioning && b.riskExpansion !== 1) ||
        j.request.some(
          (r) =>
            (r.contract && !(Array.isArray(b.contracts) && b.contracts.includes(r.contract.version))) ||
            (['events', ...profileTypes].includes(r.contract?.type) &&
              !(Array.isArray(b.profiles) && b.profiles.includes(r.contract.type))),
        )
      ) {
        await db.put('workerStatus', p.id, 'last', { at: Date.now(), status: 'incompatible' })
        return { idle: true, incompatible: true }
      }
      if (partitioning) startPartition(j, executor)
      j.status = 'running'
      j.timing ??= { waitMs: item.waitMs }
      j.timing.selectMs = item.selectMs
      let reservation
      if (j.partition) reservation = reserveState(j, Date.now(), leaseMs)
      else {
        j.attempts++
        j.until = Date.now() + leaseMs
        const lease = token()
        j.lease = hash(lease)
        reservation = { lease, rules: j.request }
      }
      await db.put('job', p.id, j.id, j)
      return {
        id: j.id,
        base: j.base,
        heads: j.heads,
        project: p.id,
        ...reservation,
        ...(replay && { replay }),
        ...(j.handoff && { handoff: { repeat: j.handoff.repeat, adapter: j.handoff.adapter } }),
        repo: p.github?.repo,
        ...(b.coverage === 1 && j.coverage && { coverage: j.coverage }),
      }
    }
    return { idle: true }
  }
  const j = await db.get('job', p.id, line(b.id, 24))
  if (j?.handoff) check(await activeHandoff(db, p, j), 'Transferência expirada ou substituída.', 409)
  // Reenvio idêntico deve recuperar a resposta se a conexão cair depois do commit.
  const receipt = action === 'complete' ? hash(JSON.stringify(b)) : null
  if (
    receipt &&
    j?.status !== 'canceled' &&
    (j?.receipt === receipt ||
      j?.stateReceipts?.includes(receipt) ||
      j?.partition?.states.some((s) => s.receipt === receipt))
  )
    return { ok: true, status: j.status, note: j.note, duplicate: true }
  check(j && j.status === 'running', 'Execução expirada ou desconhecida.', 409)
  const slot = j.partition ? reservedState(j, b) : null
  if (!slot)
    check(
      b.mask === undefined && j.until > Date.now() && hash(line(b.lease, 64)) === j.lease,
      'Execução expirada ou desconhecida.',
      409,
    )
  if (j.checks) check(await currentJob(db, p, j), 'Geração do Check expirada.', 409)
  const replay = j.replay && (await readReplay(db, p, j, env))
  if (j.replay) check(replay && j.replay.revision === b.revision, 'Fonte expirada ou versão divergente.', 409)
  if (action === 'extend') {
    const seen = await db.get('workerStatus', p.id, 'last')
    if (seen) await db.put('workerStatus', p.id, 'last', { ...seen, at: Date.now() })
    if (slot) {
      slot.until = Date.now() + leaseMs
      updateProgress(j)
    } else j.until = Date.now() + leaseMs
    await db.put('job', p.id, j.id, j)
    return { ok: true }
  }
  if (b.error) {
    if (slot && slot.attempts < 3) {
      j.stateReceipts ??= []
      j.stateReceipts.push(receipt)
      delete slot.lease
      delete slot.until
      updateProgress(j)
      await db.put('job', p.id, j.id, j)
      return { ok: true, status: 'running' }
    }
    j.receipt = receipt
    await outcome(db, j, 'error', 'O executor não pôde medir. Verifique os registros locais.')
    return { ok: true }
  }
  if (replay) {
    const { status, note, result } = judgeReplay(replay.plan, b.trials)
    j.receipt = receipt
    j.replayResult = result
    await outcome(db, j, status, note)
    return { ok: true, status, note }
  }
  if (j.handoff) return finishHandoff(db, j, b.reports, receipt)
  const reports = slot ? await collectState(db, j, slot, b, receipt) : b.reports
  if (slot && !reports) return { ok: true, status: 'running' }
  j.receipt = receipt
  check(Array.isArray(reports) && reports.length === j.rules.length, 'Faltam resultados.')
  // Tempos enviados pelo executor são informativos. Não entram na prova nem na cobrança.
  if (!slot) addTiming(j, b.timing)
  const refs = [j.base, ...j.heads.map((h) => h.sha)]
  const errors = [],
    partial = [],
    results = []
  j.runs = []
  for (const [i, rule] of j.request.entries()) {
    const report = reportOf(reports[i])
    const { parents, adapter } = reports[i]
    check(
      typeof adapter === 'string' && /^[0-9a-f]{64}$/.test(adapter),
      'Identificação do adaptador ausente ou inválida. Atualize o executor.',
      422,
    )
    check(
      parents === undefined || (Array.isArray(parents) && parents.length === j.heads.length),
      'Vínculos Git inválidos.',
      422,
    )
    check(
      JSON.stringify(report.commits) === JSON.stringify(refs) && matchesRule(report, rule),
      'Resultado de outra execução.',
      409,
    )
    const row = await record(
      db,
      p,
      'Executor',
      {
        report,
        agents: j.heads.map((h) => h.agent),
        job: j.id,
        pr: j.heads[0].pr,
        ruleId: rule.id,
        adapter,
        parents: parents?.map((v) => (v === null ? null : ref(v))),
      },
      j,
    )
    j.runs.push(row.id)
    const s = analyze(report)
    const sampled = row.coverage.mode !== 'exhaustive' && row.coverage.requiresRerun
    if (sampled) {
      const c = row.coverage
      partial.push(
        rule.name +
          ' · Cobertura parcial · ' +
          c.measured.length +
          '/' +
          s.count +
          ' estados medidos · ' +
          c.gaps.length +
          ' lacunas' +
          (c.exhausted ? ' · orçamento esgotado' : '') +
          '. Repita com a matriz exaustiva.',
      )
      j.highlight ??= row.id
    }
    if (j.checks) {
      const decision = judgeCheck(s, j.checks)
      const description = resultDescription(rule.name, s, j.checks, decision)
      const required =
        !j.checks.group && j.checks.policy.checkScope === 'individual' ? decision.individual : s.status
      if (decision.blocked && (!sampled || required === 'failed' || required === 'failed-base')) {
        if (!errors.length) j.highlight = row.id
        errors.push(description)
      } else {
        if (!j.highlight && s.status !== 'passed') j.highlight = row.id
        results.push(description)
      }
    } else if (s.status !== 'passed' && (!sampled || s.failed.length))
      errors.push(
        rule.name +
          ' · ' +
          (s.comparison === 'base-failed-final-passed'
            ? 'base divergente, combinação final aprovada'
            : s.status === 'failed-base'
              ? 'a base já diverge'
              : s.status) +
          ' · ' +
          s.rollout.failed +
          '/' +
          s.rollout.total +
          ' ordens com divergência',
      )
  }
  const current = (await approved(db, p)).map((r) => r.id).sort()
  if (j.checks && JSON.stringify(current) !== JSON.stringify([...j.rules].sort()))
    errors.push('Regras mudaram. Solicite nova análise.')
  if (j.checks?.blocking)
    errors.push('A auditoria encontrou alertas fortes ou arquivos pendentes de análise.')
  const detail = j.checks && [scopeDescription(j.checks), ...partial, ...errors, ...results].join('\n\n')
  const note = j.checks
    ? detail.length > 6000
      ? detail.slice(0, 5900) + '\n\nResumo parcial. Confira as demais regras no painel.'
      : detail
    : [...partial, ...errors].join('\n').slice(0, 6000) ||
      j.rules.length + ' regra(s) passaram em ' + (1 << j.heads.length) + ' combinações.'
  await outcome(db, j, errors.length ? 'failed' : partial.length ? 'incomplete' : 'passed', note)
  return { ok: true, status: j.status, note }
}
