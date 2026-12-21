import { profileTypes } from '../lib/profiles.mjs'
import { id, hash, token, now, requireThat as check, log, integer, line, charge, may } from './common.mjs'
import { judgeCheck, resultDescription, scopeDescription } from './check-results.mjs'
import { currentJob } from './checks.mjs'
import { nextSequence, matchesRule } from './evidence.mjs'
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
  const j = await enqueue(
    db,
    p,
    ctx.actor,
    { base: b.base, heads, coverage, preview, estimateId: b.estimateId },
    b.ruleId ? [b.ruleId] : null,
  )
  return preview ? j : { id: j.id, coverage: j.coverage }
}
export async function outcome(db, job, status, note) {
  job.status = status
  job.note = note
  job.finished = now()
  delete job.lease
  delete job.until
  await db.remove('queue', job.p, job.id)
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
export async function runner(db, key, action, b) {
  const p = await runnerProject(db, key)
  if (action === 'claim') {
    const compatible = b.protocol === undefined || b.protocol === 1
    const status = !compatible ? 'incompatible' : b.protocol === undefined ? 'legacy' : 'ready'
    const seen = await db.get('workerStatus', p.id, 'last')
    if (seen?.status !== status || Date.now() - seen.at >= 30000)
      await db.put('workerStatus', p.id, 'last', { at: Date.now(), status })
    if (!compatible) return { idle: true, incompatible: true }
    // A transação do store serializa a seleção e a gravação da reserva entre réplicas.
    // Limite de limpeza por transação para não monopolizar o banco após uma interrupção.
    for (let cleaned = 0; cleaned < 32; cleaned++) {
      const item = await db.nextQueued(p.id, Date.now())
      if (!item) break
      const j = item.job
      if (j.attempts >= 3) {
        await outcome(db, j, 'error', 'Execução expirou três vezes.')
        continue
      }
      if (
        (j.coverage && j.coverage.mode !== 'exhaustive' && b.coverage !== 1) ||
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
      j.status = 'running'
      j.timing ??= { waitMs: item.waitMs }
      j.timing.selectMs = item.selectMs
      j.attempts++
      j.until = Date.now() + leaseMs
      const lease = token()
      j.lease = hash(lease)
      await db.put('job', p.id, j.id, j)
      return {
        id: j.id,
        base: j.base,
        heads: j.heads,
        rules: j.request,
        lease,
        repo: p.github?.repo,
        ...(b.coverage === 1 && j.coverage && { coverage: j.coverage }),
      }
    }
    return { idle: true }
  }
  const j = await db.get('job', p.id, line(b.id, 24))
  // Reenvio idêntico deve recuperar a resposta se a conexão cair depois do commit.
  const receipt = action === 'complete' ? hash(JSON.stringify(b)) : null
  if (receipt && j?.receipt === receipt) return { ok: true, status: j.status, note: j.note, duplicate: true }
  check(
    j && j.status === 'running' && j.until > Date.now() && hash(line(b.lease, 64)) === j.lease,
    'Execução expirada ou desconhecida.',
    409,
  )
  if (j.checks) check(await currentJob(db, p, j), 'Geração do Check expirada.', 409)
  if (action === 'extend') {
    const seen = await db.get('workerStatus', p.id, 'last')
    if (seen) await db.put('workerStatus', p.id, 'last', { ...seen, at: Date.now() })
    j.until = Date.now() + leaseMs
    await db.put('job', p.id, j.id, j)
    return { ok: true }
  }
  j.receipt = receipt
  if (b.error) {
    await outcome(db, j, 'error', 'O executor não pôde medir. Verifique os registros locais.')
    return { ok: true }
  }
  check(Array.isArray(b.reports) && b.reports.length === j.rules.length, 'Faltam resultados.')
  // Tempos enviados pelo executor são informativos. Não entram na prova nem na cobrança.
  if (b.timing && j.timing) {
    for (const field of ['gitMs', 'probeMs']) {
      const ms = b.timing[field]
      if (Number.isSafeInteger(ms) && ms >= 0 && ms <= 604800000) j.timing[field] = ms
    }
  }
  const refs = [j.base, ...j.heads.map((h) => h.sha)]
  const errors = [],
    partial = [],
    results = []
  j.runs = []
  for (const [i, rule] of j.request.entries()) {
    const report = reportOf(b.reports[i])
    const { parents, adapter } = b.reports[i]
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
      const required = j.checks.policy.checkScope === 'individual' ? decision.individual : s.status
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
