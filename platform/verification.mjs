import { analyze } from '../lib/matrix.mjs'
import { verificationGroups } from '../lib/coverage.mjs'
import { currentJob, invalidateVerification, same } from './checks.mjs'
import { contractOf, historicalEvidence, matchesRule } from './evidence.mjs'
import { reportOf, approved } from './projects.mjs'
import { activeDraft, sameBinding } from './repairs.mjs'
import { hash, id, token, charge, now, log, may, requireThat as check } from './common.mjs'

const scope = (p) => p.w + '/' + p.id
const credential = (db, p) => db.get('verifier', scope(p), 'current')
export const verification = (db, p) => db.get('verification', scope(p), 'current')
export const saveVerification = (db, p, row) => db.put('verification', scope(p), 'current', row)
const stale = 'Verificação vencida ou revisão divergente.'
const selected = ({ id, image, adapter }) => ({ id, image, adapter })

export async function revokeVerifier(db, p) {
  const old = await credential(db, p)
  if (!old) return
  await db.remove('verifierBearer', '', old.digest)
  await db.remove('verifier', scope(p), 'current')
  await invalidateVerification(db, p)
}

export async function configureVerifier(db, ctx, p, b) {
  may(ctx, 'owner')
  check(db.brain && p.github, 'Vincule o GitHub e configure o PostgreSQL.', 409)
  await revokeVerifier(db, p)
  if (b.revoke === true) {
    await log(db, p.w, ctx.actor, 'Revogou verificador independente', p.id)
    return { revoked: true }
  }
  const { image, adapter } = b
  check(
    typeof image === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(image) &&
      typeof adapter === 'string' &&
      /^[a-f0-9]{64}$/.test(adapter),
    'Informe o ID da imagem Docker e a identidade do adaptador protegido.',
  )
  const key = 'cpv_' + token()
  const record = { id: id(), w: p.w, p: p.id, ...p.github, base: p.base, image, adapter, digest: hash(key) }
  await db.put('verifier', scope(p), 'current', record)
  await db.put('verifierBearer', '', record.digest, { w: p.w, p: p.id })
  await log(db, p.w, ctx.actor, 'Fixou verificador independente', p.id + '/' + record.id)
  return { ...selected(record), key }
}

// Reconstruir tudo a partir da prova e do Check originais, inclusive as regras vizinhas.
// O agente não escolhe os dados de entrada das regras nem os commits a medir.
export async function pinnedPlan(db, p) {
  const policy = await activeDraft(db, p)
  const q = policy?.proposal
  const verifier = await credential(db, p)
  if (!q?.sourceJob || !q.commit || !q.tree || !q.contentHash || !verifier || !sameBinding(p, verifier))
    return
  const job = await db.get('job', p.id, q.sourceJob)
  if (!(await currentJob(db, p, job)) || job.checks.group || job.checks.blocking || job.base !== q.baseSha)
    return
  const rules = await approved(db, p)
  const revisions = new Map(rules.map((r) => [r.id, contractOf(r)]))
  if (
    !same(rules.map((r) => r.id).sort(), job.checks.rules) ||
    !same(job.request.map((r) => r.id).sort(), job.checks.rules) ||
    !job.request.every((r) => revisions.get(r.id) === contractOf(r))
  )
    return
  const rule = rules.find((r) => r.id === q.ruleId)
  const issue = await db.get('finding', p.id, q.caseId)
  if (!rule || contractOf(rule) !== q.ruleRevision || issue?.status !== 'open' || issue.lastRun !== q.runId)
    return
  const { failure } = (await historicalEvidence(db, p, issue, rule)) ?? {}
  if (
    !failure ||
    failure.job !== job.id ||
    failure.source !== 'worker' ||
    failure.scope.adapter !== verifier.adapter
  )
    return
  const [minimum] = analyze(failure.report).minimal
  const target = job.heads.findIndex((h) => h.pr === q.pr && h.sha === q.head)
  if (target < 0 || !(minimum & (1 << target))) return
  const plan = {
    project: p.id,
    repo: p.github.repo,
    base: job.base,
    heads: job.heads.map(({ pr, sha, author }) => ({ pr, sha, author })),
    rules: job.request,
    ruleId: q.ruleId,
    minimum,
    target,
    repeat: failure.scope.repeat,
    commit: q.commit,
    tree: q.tree,
    path: q.path,
    contentHash: q.contentHash,
    adapter: verifier.adapter,
    image: verifier.image,
  }
  const revision = hash(
    JSON.stringify([
      policy.id,
      q.id,
      q.digest,
      job.id,
      job.receipt,
      job.checks.generation,
      verifier.id,
      plan,
    ]),
  )
  return { plan, revision, policy, q, verifier }
}

export async function currentPlan(db, p, row) {
  if (!row || row.invalidated || row.until <= (await db.clock()).getTime()) return
  const data = await pinnedPlan(db, p)
  if (
    data &&
    data.revision === row.revision &&
    data.q.id === row.proposalId &&
    data.verifier.id === row.verifierId
  )
    return data
}

export async function startVerification(db, ctx, p, b) {
  may(ctx, 'owner')
  check(
    Object.keys(b).every((k) => ['project', 'id', 'digest'].includes(k)),
    'Solicitação inválida.',
  )
  const pin = await pinnedPlan(db, p)
  check(
    pin && pin.q.id === b.id && pin.q.digest === b.digest,
    'Confira a prova, o Check e o verificador independente.',
    409,
  )
  const { q, policy, verifier, revision, plan } = pin
  const old = await verification(db, p)
  if (old?.proposalId === q.id && old.verifierId === verifier.id) {
    check(!old.invalidated && old.revision === revision, stale, 409)
    return { id: old.id, status: old.status }
  }
  await charge(db, await db.get('space', '', p.w))
  const row = {
    id: id(),
    revision,
    proposalId: q.id,
    sourceJob: q.sourceJob,
    verifierId: verifier.id,
    repoId: p.github.repoId,
    install: p.github.install,
    commit: q.commit,
    branch: q.branch,
    number: q.number,
    base: plan.base,
    sources: plan.heads.map((h) => h.sha),
    ruleRevisions: plan.rules.map(contractOf),
    minimum: plan.minimum,
    repeat: plan.repeat,
    image: plan.image,
    adapter: plan.adapter,
    tree: q.tree,
    status: 'waiting',
    created: now(),
    until: Date.parse(policy.expiresAt),
  }
  await saveVerification(db, p, row)
  await log(db, p.w, ctx.actor, 'Solicitou verificação independente', row.id + '/' + revision)
  return { id: row.id, status: row.status }
}

function judge(plan, reports) {
  const missing = { decision: 'review', reason: 'incomplete' }
  if (!Array.isArray(reports) || reports.length !== plan.rules.length + 2) return missing
  let index = 0,
    measured = 0
  const reportHashes = [],
    failures = []
  try {
    for (const group of verificationGroups(plan)) {
      const commits = [plan.base, ...group.heads.map((h) => h.sha)]
      const fixed = group.heads.findIndex((h) => h.sha === plan.commit)
      for (const rule of group.rules) {
        const raw = reports[index]
        const report = reportOf(raw)
        if (
          raw.adapter !== plan.adapter ||
          raw.ruleId !== rule.id ||
          raw.contractId !== contractOf(rule) ||
          report.repeat !== plan.repeat ||
          report.sequences !== undefined ||
          !matchesRule(report, rule) ||
          !same(report.commits, commits) ||
          !Array.isArray(raw.parents) ||
          raw.parents.length !== group.heads.length ||
          (fixed >= 0 && raw.parents[fixed] !== plan.heads[plan.target].sha)
        )
          return missing
        const result = analyze(report)
        if (result.unknown.length || result.status === 'failed-base') return missing
        if (!index && !result.minimal.includes(result.count - 1))
          return { decision: 'review', reason: 'control' }
        if (index && result.status !== 'passed') failures.push({ index, failed: result.failed })
        measured += result.count
        reportHashes.push(hash(JSON.stringify(report)))
        index++
      }
    }
  } catch {
    return missing
  }
  return {
    decision: failures.length ? 'rejected' : 'passed',
    reason: failures.length ? 'regression' : 'complete',
    measured,
    reportHashes,
    failures,
  }
}

export async function verifierRequest(db, key, action, b) {
  const binding = key && (await db.get('verifierBearer', '', hash(key)))
  const p = binding && (await db.tokenProject(binding))
  const verifier = p && (await credential(db, p))
  check(
    verifier && verifier.digest === hash(key) && sameBinding(p, verifier),
    'Credencial do verificador inválida.',
    401,
  )
  if (action === 'inspect') return { protocol: 1, project: p.id, repo: p.github.repo, base: p.base }
  check(b.image === verifier.image && b.adapter === verifier.adapter, 'Ambiente divergente.', 409)
  const row = await verification(db, p)
  if (action === 'claim') {
    check(b.protocol === 1, 'Protocolo inválido.')
    if (row?.status !== 'waiting') return { idle: true }
    const pin = await currentPlan(db, p, row)
    if (!pin) return { idle: true }
    const lease = token()
    Object.assign(row, { lease: hash(lease), status: 'running' })
    await saveVerification(db, p, row)
    return { ...pin.plan, id: row.id, revision: row.revision, until: row.until, lease }
  }
  const receipt = hash(JSON.stringify(b))
  check(row && row.id === b.id && b.revision === row.revision && !row.invalidated, stale, 409)
  if (row.receipt === receipt) return { status: row.status, duplicate: true }
  check(row.status === 'running' && typeof b.lease === 'string' && hash(b.lease) === row.lease, stale, 409)
  const pin = await currentPlan(db, p, row)
  check(pin, stale, 409)
  delete row.lease
  Object.assign(row, judge(pin.plan, b.error ? null : b.reports), {
    receipt,
    status: 'publishing',
    finished: now(),
  })
  await saveVerification(db, p, row)
  const task = {
    type: 'verification',
    id: 'verify:' + row.id,
    w: p.w,
    p: p.id,
    repoId: row.repoId,
    install: row.install,
    attempts: 0,
  }
  await db.put('task', '', task.id, task)
  await log(db, p.w, 'Verificador', 'Recebeu medição independente', row.id + '/' + row.revision)
  return { status: row.status }
}

export async function verificationView(db, p, view) {
  const verifier = await credential(db, p)
  if (verifier && sameBinding(p, verifier)) view.verifier = selected(verifier)
  // Projeção fechada inclusive depois de recolher a branch. O recibo registra
  // o resultado na publicação e a perda posterior de validade separadamente.
  view.history = (await db.list('verificationProof', scope(p), 10))
    .filter((proof) => proof.repoId === p.github.repoId && proof.install === p.github.install)
    .map(
      ({
        id,
        commit,
        revision,
        base,
        sources,
        tree,
        minimum,
        ruleRevisions,
        image,
        adapter,
        repeat,
        reportHashes,
        checkId,
        measured,
        reason,
        invalidated,
        published,
        status,
      }) => ({
        id,
        commit,
        revision,
        base,
        sources,
        tree,
        minimum,
        ruleRevisions,
        image,
        adapter,
        repeat,
        reportHashes,
        checkId,
        measured,
        reason,
        invalidated,
        published,
        publishedStatus: status,
        status: invalidated ? 'review' : status,
      }),
    )
  const q = view.proposal
  if (q?.status !== 'draft') return
  const row = await verification(db, p)
  q.verification = { status: 'review', humanReview: true }
  if (!row || row.proposalId !== q.id || row.verifierId !== verifier?.id) {
    q.verification.canStart = Boolean(verifier && (await pinnedPlan(db, p)))
    if (verifier && !q.verification.canStart) q.verification.reason = 'source'
    return
  }
  if (!(await currentPlan(db, p, row))) {
    q.verification.reason = 'stale'
    return
  }
  const {
    id,
    status,
    commit,
    revision,
    reportHashes,
    measured,
    reason,
    minimum,
    failures,
    checkId,
    finished,
  } = row
  q.verification = {
    id,
    status,
    commit,
    revision,
    reportHashes,
    measured,
    reason,
    minimum,
    failures,
    checkId,
    finished,
    humanReview: status !== 'passed',
  }
}
