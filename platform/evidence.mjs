import { hash, id, line, log, now, requireThat as check, may } from './common.mjs'
import { canonical, revisionContent, STRUCTURED } from '../lib/measurement.mjs'
import { analyze, code } from '../lib/matrix.mjs'
import { incidentAttemptKey, incidentReadingValid, incidentStatus } from './incident-rules.mjs'

// Ordem lógica dentro da mesma transação que agenda, importa ou conclui o trabalho.
// Não comparar relógios de réplicas nem desempatar execuções por UUID.
export async function nextSequence(db, project) {
  const seq = (await db.get('sequence', project, 'evidence'))?.value || 0
  await db.put('sequence', project, 'evidence', { value: seq + 1 })
  return seq + 1
}

export const contractOf = (rule) => hash(revisionContent(rule))

// Não basta ecoar o hash. Conferir também os parâmetros usados para julgar a matriz.
export function matchesRule(report, rule) {
  if (!report || !rule || report.rule !== rule.name || report.unit !== rule.unit) return false
  if (rule.contract === undefined)
    return (
      report.format !== STRUCTURED &&
      report.contract === undefined &&
      report.ruleRevision === undefined &&
      report.expected === rule.expected
    )
  try {
    return (
      report.format === STRUCTURED &&
      rule.contract?.version === 2 &&
      rule.ruleRevision === contractOf(rule) &&
      report.ruleRevision === rule.ruleRevision &&
      canonical(report.contract) === canonical(rule.contract) &&
      canonical(report.expected) === canonical(rule.expected)
    )
  } catch {
    return false
  }
}

export function scopeFor(p, rule, report, job, adapter, parents) {
  const refs = report.commits
  return {
    project: p.id,
    repo: job ? job.repoId : (p.github?.repoId ?? null),
    base: refs?.[0] ?? null,
    contract: rule ? contractOf(rule) : null,
    spec: job ? job.spec : hash(p.spec || ''),
    adapter: adapter || null,
    repeat: report.repeat || 1,
    participants: report.branches.map((label, i) =>
      refs
        ? {
            sha: refs[i + 1],
            pr: job?.heads[i]?.pr ?? null,
            parent: parents?.[i] ?? null,
          }
        : { label },
    ),
  }
}

function identity(row, failed, byCommit = false) {
  const { repo, base, participants, contract, spec } = row.scope
  const keys = participants.map((x) =>
    !byCommit && x.pr ? ['pr', x.pr] : x.sha ? ['sha', x.sha] : ['label', x.label],
  )
  return hash(
    JSON.stringify([
      row.ruleId,
      row.title,
      row.report.unit,
      row.report.contract ? canonical(row.report.expected) : row.report.expected,
      contract,
      spec,
      repo,
      base,
      keys,
      failed,
    ]),
  )
}

// A origem mínima é o máximo no conjunto upload < worker. A operação é
// associativa, comutativa e idempotente, inclusive em reentregas.
export function requiredSource(current, incoming) {
  if (![undefined, 'worker', 'upload'].includes(current) || !['worker', 'upload'].includes(incoming))
    return 'unknown'
  return current === 'worker' || incoming === 'worker' ? 'worker' : 'upload'
}

export async function addOccurrence(db, pid, row, analysis, seq, { legacy, protection } = {}) {
  const scope = row.scope
  const key = (legacy ? 'legacy:' : '') + identity(row, analysis.failed)
  const exact = identity(row, analysis.failed, true)
  const alias = await db.get('caseByCommit', pid, exact)
  // Um relatório importado pode citar os mesmos commits. Nunca inventar números de PR.
  let previous = await db.get('open', pid, key)
  if (!legacy && !previous && alias) {
    const match = await db.get('open', pid, alias.key)
    if (match?.id === alias.id) {
      if (!scope.participants.some((x) => x.pr)) previous = match
      else if (!match.scope.participants.some((x) => x.pr)) {
        // A primeira medição autenticada associa os PRs à importação dos mesmos SHAs.
        await db.remove('open', pid, match.key)
        previous = { ...match, key }
      }
    }
  }
  const issue = previous || {
    id: legacy?.id || id(),
    key,
    title: row.title,
    firstRun: row.id,
    opened: row.at,
    ruleId: row.ruleId,
    status: 'open',
    scope,
    ...protection,
    ...(legacy && { protectedBy: legacy.protectedBy, reviewRequired: true, legacyId: legacy.legacyId }),
  }
  const occurrence = {
    id: row.id,
    issueId: issue.id,
    ruleId: row.ruleId,
    at: row.at,
    source: row.source,
    sequence: seq,
    failed: analysis.failed,
    unknown: analysis.unknown,
    scope,
  }
  check(!(await db.get('occurrence', pid, row.id)), 'Ocorrência já registrada.', 409)
  await db.put('occurrence', pid, row.id, occurrence)
  Object.assign(issue, {
    lastRun: row.id,
    last: row.at,
    sequence: seq,
    requiredSource: requiredSource(issue.requiredSource, row.source),
    minRepeat: Math.max(issue.minRepeat || 1, scope.repeat),
    minimal: analysis.minimal.map(code),
    pending: analysis.pending,
    failed: analysis.failed,
  })
  if (previous && scope.adapter && previous.scope.adapter && scope.adapter !== previous.scope.adapter)
    issue.reviewRequired = true
  if (issue.requiredSource === 'unknown') issue.reviewRequired = true
  if (!previous || (row.source === 'worker' && !previous.scope.participants.some((x) => x.pr)))
    issue.scope = { ...scope, adapter: scope.adapter || previous?.scope.adapter || null }
  if (!legacy && scope.base) await db.put('caseByCommit', pid, exact, { key: issue.key, id: issue.id })
  if (protection) await db.put('incidentFinding', pid, row.ruleId, { id: issue.id })
  await db.put('open', pid, issue.key, issue)
  await db.put('finding', pid, issue.id, issue)
  return issue
}

function coverage(before, after, mapping) {
  if (
    before.project !== after.project ||
    before.repo !== after.repo ||
    before.base !== after.base ||
    before.contract !== after.contract ||
    before.spec !== after.spec ||
    (before.adapter && before.adapter !== after.adapter)
  )
    return 'coverage_missing'
  const a = before.participants,
    b = after.participants
  if (a.length !== b.length) return 'coverage_missing'
  const distinct = (parts) => new Set(parts.map((p) => p.sha ?? p.label)).size === parts.length
  if (!distinct(a) || !distinct(b)) return 'mapping_required'
  for (const [i, from] of a.entries()) {
    const to = b[i]
    if (from.pr || to.pr) {
      if (!from.pr || from.pr !== to.pr || !before.repo) return 'coverage_missing'
    } else if (from.sha) {
      if (!to.sha || b.some((x, j) => j !== i && x.sha === from.sha)) return 'coverage_missing'
      if (
        from.sha !== to.sha &&
        from.sha !== to.parent &&
        !(mapping?.from[i] === from.sha && mapping.to[i] === to.sha)
      )
        return 'mapping_required'
    } else if (!from.label || from.label !== to.label) return 'coverage_missing'
  }
  return null
}

// Único predicado de leitura e escrita. Recalcular a matriz, sem confiar no resumo.
export function eligibility(issue, proof, rule, mapping) {
  if (issue.status !== 'open' || issue.reviewRequired || !issue.scope) return 'review_required'
  if (
    !rule ||
    rule.status !== 'approved' ||
    rule.id !== (issue.protectedBy || issue.ruleId) ||
    proof?.ruleId !== rule.id ||
    !proof.scope
  )
    return 'rule_mismatch'
  if (!Number.isSafeInteger(proof.started) || !(proof.started > issue.sequence)) return 'stale_proof'
  if (
    !['worker', 'upload'].includes(issue.requiredSource) ||
    !['worker', 'upload'].includes(proof.source) ||
    (issue.requiredSource === 'worker' && proof.source !== 'worker') ||
    (proof.source === 'worker' && !proof.job)
  )
    return 'source_insufficient'
  const r = proof.report
  if (
    !matchesRule(r, rule) ||
    (rule.contract &&
      (proof.scope.contract !== rule.ruleRevision || issue.scope.contract !== rule.ruleRevision)) ||
    (issue.scope.contract && issue.scope.contract !== contractOf(rule))
  )
    return 'rule_mismatch'
  try {
    if (
      analyze(r).status !== 'passed' ||
      (r.repeat || 1) < (issue.minRepeat || 1) ||
      r.branches.length !== proof.scope.participants.length
    )
      return 'proof_inconclusive'
  } catch {
    return 'proof_inconclusive'
  }
  const compatible = mapping?.runId === proof.id && mapping?.sequence === issue.sequence ? mapping : null
  return coverage(issue.scope, proof.scope, compatible)
}

// Laços de sucessão são definidos pelo servidor na criação das versões.
// A versão original continua vinculada à ocorrência e à proteção histórica.
async function caseAndRule(db, p, issueId) {
  const issue = await db.get('finding', p.id, line(issueId, 24))
  check(issue?.status === 'open', 'Regressão não está aberta. Atualize a lista.', 409)
  const rule = await db.get('rule', p.id, issue.protectedBy || issue.ruleId || '')
  const successors = new Map()
  if (!issue.incident && rule?.status === 'archived' && issue.scope?.contract === contractOf(rule)) {
    const rules = new Map((await db.list('rule', p.id, 500)).map((r) => [r.id, r]))
    for (const next of rules.values()) {
      if (next.status !== 'approved' || contractOf(next) !== issue.scope.contract) continue
      const seen = new Set()
      let parent = next.supersedes
      while (parent && !seen.has(parent)) {
        if (parent === rule.id) {
          successors.set(next.id, next)
          break
        }
        seen.add(parent)
        parent = rules.get(parent)?.supersedes
      }
    }
  }
  const incidentReason = issue.incident && (await incidentStatus(db, p, issue, rule))
  return { issue, rule, successors, incidentReason }
}

async function verify(db, p, issue, proof, rule, mapping = issue.mapping) {
  const reason = eligibility(issue, proof, rule, mapping)
  if (reason) return reason
  if (proof.scope.spec !== hash(p.spec || '') || proof.scope.repo !== (p.github?.repoId ?? null))
    return 'coverage_missing'
  if (proof.source === 'worker') {
    const job = await db.get('job', p.id, proof.job)
    if (
      !job?.receipt ||
      job.invalidated ||
      !job.runs?.includes(proof.id) ||
      !['passed', 'failed'].includes(job.status)
    )
      return 'source_insufficient'
    if (issue.incident) {
      if (job.status !== 'passed' || !incidentReadingValid(job, proof, rule)) return 'source_insufficient'
      const latest = await db.get('incidentAttempt', p.id, incidentAttemptKey(rule.id, job))
      if (latest && latest.id !== job.id) return 'incident_superseded'
    }
  }
  return null
}

// A consulta histórica recusa a leitura inteira quando o recibo ou a reserva
// divergem. A classificação vem da matriz, não do resumo armazenado.
export async function checkedReading(db, p, run, rule, status) {
  if (
    !run?.report ||
    run.scope?.project !== p.id ||
    run.ruleId !== rule.id ||
    run.scope.contract !== contractOf(rule) ||
    run.scope.spec !== hash(p.spec || '') ||
    run.scope.repo !== (p.github?.repoId ?? null) ||
    !matchesRule(run.report, rule)
  )
    return false
  try {
    const result = analyze(run.report)
    if (result.status !== status || result.unknown.length) return false
  } catch {
    return false
  }
  if (run.source !== 'worker') return run.source === 'upload' && !rule.incident
  const job = await db.get('job', p.id, run.job)
  if (
    !job?.receipt ||
    job.invalidated ||
    job.status !== status ||
    job.w !== p.w ||
    job.p !== p.id ||
    job.id !== run.job ||
    !job.runs?.includes(run.id) ||
    job.started !== run.started ||
    !job.rules?.includes(rule.id) ||
    job.spec !== run.scope.spec ||
    job.repoId !== run.scope.repo ||
    job.base !== run.scope.base ||
    job.base !== run.report.commits?.[0] ||
    job.heads?.length !== run.scope.participants.length ||
    !job.heads.every(
      (head, i) => head.sha === run.scope.participants[i].sha && head.sha === run.report.commits[i + 1],
    )
  )
    return false
  if (rule.incident) {
    const latest = await db.get('incidentAttempt', p.id, incidentAttemptKey(rule.id, job))
    if (latest && latest.id !== job.id) return false
  }
  return true
}

// Não reabrir nem atualizar um caso ao consultar a correção. Reaplicar os
// critérios de encerramento na mesma transação da leitura.
export async function historicalEvidence(db, p, issue, rule) {
  if (
    !['open', 'resolved'].includes(issue.status) ||
    issue.reviewRequired ||
    issue.scope?.project !== p.id ||
    issue.scope.spec !== hash(p.spec || '') ||
    issue.scope.repo !== (p.github?.repoId ?? null) ||
    issue.scope.contract !== contractOf(rule) ||
    (issue.protectedBy || issue.ruleId) !== rule.id ||
    Boolean(issue.incident) !== Boolean(rule.incident)
  )
    return null
  const failure = await db.get('run', p.id, issue.lastRun)
  const occurrence = await db.get('occurrence', p.id, issue.lastRun)
  if (
    !failure ||
    failure.id !== issue.lastRun ||
    failure.source !== issue.requiredSource ||
    occurrence?.issueId !== issue.id ||
    occurrence.sequence !== issue.sequence ||
    !(await checkedReading(db, p, failure, rule, 'failed'))
  )
    return null
  if (issue.incident && (await incidentStatus(db, p, issue, rule))) return null
  if (issue.status === 'open') {
    const current = await db.get('open', p.id, issue.key)
    return current?.id === issue.id && current.lastRun === issue.lastRun ? { failure } : null
  }
  const proof = await db.get('run', p.id, issue.resolvedBy)
  const resolution = await db.get('resolution', p.id, issue.id)
  if (
    !proof ||
    proof.id !== issue.resolution?.runId ||
    proof.id !== resolution?.runId ||
    issue.resolution.sequence !== issue.sequence ||
    issue.resolution.ruleId !== rule.id ||
    !(await checkedReading(db, p, proof, rule, 'passed'))
  )
    return null
  const context = { issue: { ...issue, status: 'open' }, rule, successors: new Map() }
  if ((await assess(db, p, context, proof)).reason) return null
  return { failure, proof }
}

export async function candidates(db, p, query) {
  const context = await caseAndRule(db, p, query.get('issueId'))
  const { issue } = context
  const cursor = query.get('cursor')
  const source = query.get('source'),
    ruleId = query.get('ruleId'),
    revision = query.get('revision')?.toLowerCase(),
    date = query.get('date')
  check(!source || ['worker', 'upload'].includes(source), 'Origem inválida.')
  check(!ruleId || /^[a-f0-9]{24}$/.test(ruleId), 'Regra inválida.')
  check(!revision || /^[a-f0-9]{4,64}$/.test(revision), 'Use pelo menos quatro caracteres do commit.')
  check(!date || /^\d{4}-\d{2}-\d{2}$/.test(date), 'Data inválida.')
  const page = await db.page('run', p.id, cursor === null ? 60 : 12, cursor, {
    source,
    ruleId,
    revision,
    date,
  })
  const items = []
  for (const run of page.items) {
    const { reason, successor } = await assess(db, p, context, run)
    const { id, at, source, title, ruleId } = run
    items.push({
      id,
      at,
      source,
      title,
      ruleId,
      commits: run.report?.commits,
      reason,
      equivalent: Boolean(successor),
      ...(!reason && cursor !== null && { observations: run.report.rows }),
    })
  }
  // Abas da versão anterior esperam uma lista de provas diretamente vinculáveis.
  if (cursor === null)
    return items.filter((x) => !x.reason && !x.equivalent).map(({ id, at, source }) => ({ id, at, source }))
  const previous = await db.get('run', p.id, issue.lastRun)
  return {
    ...page,
    items,
    lastRun: issue.lastRun,
    before: previous?.report?.rows,
    ruleId: issue.protectedBy || issue.ruleId,
  }
}

async function closeCase(db, ctx, p, issue, resolution) {
  const active = await db.get('open', p.id, issue.key)
  check(active?.id === issue.id && active.lastRun === issue.lastRun, 'O caso mudou. Atualize a lista.', 409)
  issue.closed = now()
  issue.resolution = {
    ...resolution,
    actor: ctx.actor,
    at: issue.closed,
    sequence: issue.sequence,
    requiredSource: issue.requiredSource,
  }
  const target = [
    issue.id,
    resolution.previousRuleId,
    resolution.ruleId,
    resolution.runId,
    resolution.source,
    resolution.reason,
  ]
    .filter(Boolean)
    .join(' · ')
  await db.put('resolution', p.id, issue.id, issue.resolution)
  await db.remove('open', p.id, issue.key)
  await log(
    db,
    p.w,
    ctx.actor,
    issue.status === 'dismissed' ? 'Descartou por decisão de produto' : 'Registrou correção',
    target,
  )
  return db.put('finding', p.id, issue.id, issue)
}

// Leitura e gravação passam pelo mesmo predicado. Uma sucessora nunca é
// aceita por resolve normal e não altera o contrato nem a origem da prova.
async function assess(db, p, context, proof, mapping) {
  const { issue, rule, successors } = context
  if (context.incidentReason) return { reason: context.incidentReason }
  if (issue.incident && proof?.ruleId === rule.id) {
    const parts = proof.scope?.participants
    const broken = issue.incident.broken
    if (
      parts?.length !== 1 ||
      parts[0].pr ||
      parts[0].parent !== broken ||
      parts[0].sha === broken ||
      parts[0].sha !== proof.report.commits?.[1]
    )
      return { reason: 'incident_revision' }
  }
  const successor = successors.get(proof?.ruleId)
  const target = successor ? { ...issue, protectedBy: successor.id } : issue
  const reason = await verify(db, p, target, proof, successor || rule, mapping)
  return { reason, successor }
}

export async function resolveCase(db, ctx, p, b) {
  const decision = ['equivalent', 'dismiss'].includes(b.action)
  let justification
  if (decision) {
    may(ctx, 'owner')
    justification = line(b.reason, 500, 10)
    const prior = await db.get('finding', p.id, line(b.issueId, 24))
    // Somente a repetição da mesma decisão pelo mesmo titular é idempotente.
    if (
      prior?.resolution?.action === b.action &&
      prior.resolution.actor === ctx.actor &&
      prior.resolution.reason === justification &&
      prior.lastRun === b.lastRun &&
      (b.action === 'dismiss' || prior.resolvedBy === b.runId)
    )
      return prior
  }
  const context = await caseAndRule(db, p, b.issueId)
  const { issue, rule } = context
  if (issue.incident)
    check(b.action === 'resolve' && b.lastRun === issue.lastRun, 'O incidente exige uma prova atual.', 409)
  if (decision || b.lastRun !== undefined)
    check(issue.lastRun === b.lastRun, 'O caso foi atualizado. Selecione novamente a prova.', 409)
  if (b.action === 'dismiss') {
    issue.status = 'dismissed'
    return closeCase(db, ctx, p, issue, {
      action: 'dismiss',
      ruleId: issue.protectedBy || issue.ruleId,
      reason: justification,
    })
  }
  const proof = await db.get('run', p.id, line(b.runId, 24))
  const { reason, successor } = await assess(db, p, context, proof)
  check(
    b.action === 'map' || Boolean(successor) === (b.action === 'equivalent'),
    successor
      ? 'O titular precisa reconhecer a equivalência da nova versão.'
      : 'A regra não é uma sucessora equivalente.',
    409,
  )
  if (b.action === 'map') {
    may(ctx, 'owner')
    check(reason === 'mapping_required' && issue.lastRun === b.lastRun, 'Mapeamento não aplicável.', 409)
    const mapping = {
      runId: proof.id,
      sequence: issue.sequence,
      from: b.from,
      to: b.to,
      actor: ctx.actor,
      at: now(),
      reason: line(b.reason, 500, 10),
    }
    for (const [actual, parts] of [
      [mapping.from, issue.scope.participants],
      [mapping.to, proof.scope.participants],
    ]) {
      check(
        parts.every((x) => x.sha && !x.pr) &&
          JSON.stringify(actual) === JSON.stringify(parts.map((x) => x.sha)),
        'Revise a ordem e os commits das duas matrizes.',
        409,
      )
    }
    check(!(await assess(db, p, context, proof, mapping)).reason, 'Cobertura insuficiente.', 409)
    issue.mapping = mapping
    await db.put('mapping', issue.id, proof.id, mapping)
    await db.put('open', p.id, issue.key, issue)
    await log(db, p.w, ctx.actor, 'Revisou correspondência de commits', issue.id + ' · ' + proof.id)
  } else {
    check(!reason, 'Prova recusada (' + reason + '). Confira a cobertura, a origem e a revisão do caso.', 409)
    issue.status = 'resolved'
    issue.resolvedBy = proof.id
    return closeCase(db, ctx, p, issue, {
      action: b.action,
      runId: proof.id,
      source: proof.source,
      ruleId: proof.ruleId,
      ...(issue.incident && {
        incident: { ...issue.incident, fixed: proof.report.commits[1] },
        closedSequence: await nextSequence(db, p.id),
      }),
      ...(successor && { previousRuleId: rule.id, reason: justification }),
    })
  }
  return db.put('finding', p.id, issue.id, issue)
}

// A versão anterior agrupava falhas pela regra. Só reconstruir intervalos abertos,
// preservando a linha original como evidência de migração e o histórico encerrado.
export async function migrateCases(db) {
  for await (const { scope: pid, value: legacy } of db.scan('open')) {
    if (legacy.sequence) continue
    const original = await db.get('finding', pid, legacy.id)
    const first = await db.get('run', pid, legacy.firstRun)
    const last = await db.get('run', pid, legacy.lastRun)
    await db.put('legacyFinding', pid, legacy.id, { open: legacy, finding: original })
    const rule = legacy.ruleId ? await db.get('rule', pid, legacy.ruleId) : null
    const matches = []
    if (first && last && original?.status === 'open') {
      for await (const { value: row } of db.scan('run', pid)) {
        if (row.at < first.at || row.at > last.at || row.ruleId !== legacy.ruleId) continue
        if (
          !row.ruleId &&
          (row.title !== first.title ||
            JSON.stringify(row.report?.branches) !== JSON.stringify(first.report?.branches))
        )
          continue
        try {
          const result = analyze(row.report)
          if (result.comparison === 'regression') matches.push({ row, result })
        } catch {
          /* Dados incompletos ficam preservados para revisão. */
        }
      }
    }
    if (
      !matches.some((m) => m.row.id === legacy.firstRun) ||
      !matches.some((m) => m.row.id === legacy.lastRun)
    ) {
      const held = {
        ...legacy,
        requiredSource: 'unknown',
        reviewRequired: true,
        sequence: await nextSequence(db, pid),
      }
      await db.put('open', pid, legacy.key, held)
      if (!original || original.status === 'open') await db.put('finding', pid, legacy.id, held)
      continue
    }
    await db.remove('open', pid, legacy.key)
    matches.sort(
      (a, b) =>
        a.row.at.localeCompare(b.row.at) ||
        Number(b.row.id === first.id) - Number(a.row.id === first.id) ||
        Number(a.row.id === last.id) - Number(b.row.id === last.id),
    )
    for (const { row, result } of matches) {
      const job = row.job ? await db.get('job', pid, row.job) : null
      row.scope = scopeFor({ id: pid }, rule, row.report, job)
      await addOccurrence(db, pid, row, result, await nextSequence(db, pid), {
        legacy: {
          id: row.id === first.id ? legacy.id : null,
          protectedBy: legacy.protectedBy,
          legacyId: legacy.id,
        },
      })
    }
  }
}
