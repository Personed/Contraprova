import { verificationView, revokeVerifier } from './verification.mjs'
import { enabled, offers, paused } from './stripe-catalog.mjs'
import { repairView, stopRepairs } from './repairs.mjs'
import { projectTokens } from './mcp-tokens.mjs'
import { changePolicy, policyOf, same } from './checks.mjs'
import { incidentActive, incidentOccurrence } from './incident-rules.mjs'
import { selectionPolicy } from './selection.mjs'
import { coveragePolicy, coverageResult, planCoverage } from '../lib/coverage.mjs'
import { nextSequence, scopeFor, addOccurrence, resolveCase, contractOf, matchesRule } from './evidence.mjs'
import {
  id,
  token,
  now,
  hash,
  encrypt,
  may,
  charge,
  plans,
  cleanProject,
  log,
  line,
  str,
  choice,
  project,
  integer,
  object,
  requireThat as check,
} from './common.mjs'
import { analyze, code, indices, FORMAT, validate } from '../lib/matrix.mjs'
import { audit, parseDiff } from '../lib/audit.mjs'
import { discoveryTarget, validOrigin } from '../lib/discovery.mjs'
import { validateRule, generate, modelName } from './ai.mjs'

export function aiEnv(env, ws) {
  if (ws.selfHosted || env.SHARE_AI_KEY === '1') return env
  return { ...env, OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined }
}
export function workspaceInfo({ ws, role }) {
  const pending =
    (ws.pendingSession && ws.pendingUntil > Date.now()) || ws.subscriptionStatus === 'incomplete'
  return {
    name: ws.name,
    id: ws.id,
    plan: ws.plan,
    selfHosted: ws.selfHosted,
    billing: !!ws.customer,
    subscription: ws.subscriptionStatus,
    hasSubscription: !!ws.subscription,
    checkoutReturn: role === 'owner' && pending ? ws.pendingReturn : undefined,
  }
}
export async function projectPage(db, p, kind, cursor) {
  const page = await db.page(kind, p.id, kind === 'job' ? 50 : 30, cursor)
  if (kind === 'job') {
    page.items = page.items.map(({ lease, receipt, request, partition, stateReceipts, handoff, ...job }) => job)
  } else {
    for (const issue of page.items) {
      // Casos anteriores à introdução de pending mantêm a execução como fonte de verdade.
      if (!issue.pending && !issue.minimal?.length && !issue.reviewRequired) {
        const run = await db.get('run', p.id, issue.lastRun)
        if (run?.report) issue.pending = analyze(run.report).pending
      }
    }
  }
  return page
}
export async function state(db, ctx, pid, env) {
  const { ws, role, user, actor } = ctx,
    w = ws.id
  env = aiEnv(env, ws)
  const projects = await db.list('project', w)
  const p = pid ? await project(db, ctx, pid) : projects[0]
  const month = now().slice(0, 7)
  const out = {
    workspace: workspaceInfo(ctx),
    role,
    username: actor,
    plans,
    config: {
      brain: Boolean(db.brain),
      stripe: enabled(env),
      checkoutPaused: paused(env),
      prices: paused(env) ? [] : offers(env),
      github: !!(env.GITHUB_APP_ID && env.GITHUB_PRIVATE_KEY && env.GITHUB_WEBHOOK_SECRET),
      app: env.GITHUB_APP_SLUG || '',
      byok: !!env.ENCRYPTION_KEY,
      openai: !!env.OPENAI_API_KEY,
      anthropic: !!env.ANTHROPIC_API_KEY,
    },
    usage: (await db.get('usage', w, month))?.count || 0,
    month,
    spaces: await db.list('access', user),
    members: await db.list('member', w),
    activity: await db.list('activity', w, 50),
    projects: projects.map(cleanProject),
  }
  if (!p) return out
  if (role === 'owner' && db.brain && p.github) {
    out.repair = await repairView(db, p, env.ENCRYPTION_KEY)
    await verificationView(db, p, out.repair)
  }
  const runs = await db.list('run', p.id, 60)
  const { items: analysis, ...findingsPage } = await projectPage(db, p, 'finding')
  const { items: jobs, ...jobsPage } = await projectPage(db, p, 'job')
  return {
    ...out,
    current: cleanProject(p),
    mcpTokens: role === 'owner' && db.brain ? await projectTokens(db, p) : undefined,
    proof: role === 'owner' && !p.github ? p.proof : undefined,
    rules: await db.list('rule', p.id, 500),
    runs: runs.map(({ report, ...rest }) => rest),
    historyTotal: await db.count('run', p.id),
    reviews: await db.list('review', p.id, 50),
    metrics: await db.list('metric', p.id),
    analysis,
    findingsPage,
    openTotal: await db.count('open', p.id),
    jobs,
    jobsPage,
    queueTotal: await db.count('queue', p.id),
    oldestWaitMs: (await db.nextQueued(p.id, Date.now()))?.waitMs ?? null,
    workerStatus: p.workerHash ? await db.get('workerStatus', p.id, 'last') : null,
  }
}
export async function createProject(db, ctx, b) {
  may(ctx, 'owner')
  const w = ctx.ws.id
  check((await db.count('project', w)) < plans[ctx.ws.plan].projects, 'Limite de projetos atingido.', 409)
  const p = {
    id: id(),
    w,
    name: line(b.name, 65),
    base: 'main',
    created: now(),
    proof: token(),
    provider: 'openai',
    model: 'gpt-4.1-mini',
    spec: '',
    inputRate: 0,
    outputRate: 0,
    autoAI: false,
    blockAudit: true,
    requireRuns: true,
    parallel: true,
  }
  await db.put('project', w, p.id, p)
  await log(db, w, ctx.actor, 'Criou projeto', p.name)
  return cleanProject(p)
}
export function readCoverage(input) {
  try {
    return coveragePolicy(input)
  } catch (error) {
    check(false, error.message)
  }
}
export async function configure(db, ctx, p, b, env) {
  may(ctx, 'owner')
  const previous = policyOf(p)
  if (b.name) p.name = line(b.name, 65)
  if (b.base) {
    if (p.base !== b.base) {
      await stopRepairs(db, p, ctx.actor)
      await revokeVerifier(db, p)
    }
    p.base = line(b.base, 70)
    check(/^[\w][\w.-]*(?:\/[\w.-]+)*$/.test(p.base) && !p.base.includes('..'), 'Branch base inválida.')
  }
  if (b.spec !== undefined) p.spec = str(b.spec, 3500, 0)
  if (b.provider && p.provider !== b.provider) {
    p.provider = choice(b.provider, ['anthropic', 'openai'])
    delete p.aiSecret
  }
  if (b.model) p.model = modelName(b.model)
  if (b.removeKey) delete p.aiSecret
  if (b.apiKey) p.aiSecret = encrypt(env.ENCRYPTION_KEY, p.id, line(b.apiKey, 500, 10))
  for (const k of ['inputRate', 'outputRate']) if (b[k] !== undefined) p[k] = integer(b[k], 0, 100000000)
  for (const k of ['blockAudit', 'requireRuns', 'parallel', 'autoAI'])
    if (b[k] !== undefined) p[k] = choice(b[k], [true, false])
  if (b.checkScope !== undefined) p.checkScope = choice(b.checkScope, ['batch', 'individual'])
  if (b.coverage !== undefined) {
    const policy = readCoverage(b.coverage)
    if (policy.mode === 'exhaustive') delete p.coverage
    else p.coverage = policy
  }
  if (b.selection !== undefined) {
    const selection = selectionPolicy(b.selection)
    if (selection.budget === 5 && !selection.pinned.length && !selection.excluded.length) delete p.selection
    else p.selection = selection
  }
  if (!same(previous, policyOf(p))) await changePolicy(db, p)
  else await db.put('project', ctx.ws.id, p.id, p)
  await log(db, ctx.ws.id, ctx.actor, 'Atualizou políticas e integração', p.name)
  return cleanProject(p)
}
export async function workerKey(db, ctx, p, revoke) {
  may(ctx, 'owner')
  const raw = 'cp_' + token()
  if (p.workerHash) await db.remove('runner', '', p.workerHash)
  await db.remove('workerStatus', p.id, 'last')
  if (revoke) delete p.workerHash
  else {
    p.workerHash = hash(raw)
    await db.put('runner', '', p.workerHash, { w: p.w, p: p.id })
  }
  await changePolicy(db, p)
  await log(db, p.w, ctx.actor, revoke ? 'Revogou chave do executor' : 'Gerou chave do executor', p.name)
  return { key: revoke ? null : raw }
}
export async function createRule(db, p, actor, b, extra = {}) {
  const row = { ...validateRule(b), id: id(), status: 'draft', author: actor, created: now(), ...extra }
  if (row.contract) row.ruleRevision = contractOf(row)
  if (b.discovery !== undefined) {
    check(row.contract && validOrigin(b.discovery), 'Origem da sugestão inválida.', 422)
    // A busca e a gravação usam a mesma transação serializada. Uma repetição nunca reescreve a edição.
    const rules = await db.list('rule', p.id, 500)
    if (row.supersedes) {
      const base = rules.find((r) => r.id === row.supersedes)
      check(base?.status === 'approved', 'A regra escolhida mudou. Revise a proposta novamente.', 409)
    }
    const current = discoveryTarget(rules, b.discovery.test, row.supersedes)
    if (current) return { ...current, reused: true }
    const sameRevision = rules.find((r) => r.ruleRevision === row.ruleRevision)
    const otherTarget = rules.some(
      (r) =>
        r.status === 'draft' &&
        r.supersedes !== row.supersedes &&
        (r.ruleRevision === row.ruleRevision || (!row.supersedes && r.discovery?.test === b.discovery.test)),
    )
    check(!otherTarget, 'Já existe um rascunho com outro destino. Revise a regra existente.', 409)
    if (sameRevision) return { ...sameRevision, reused: true }
    row.discovery = b.discovery
    row.source = 'Assistente de testes'
  }
  check((await db.count('rule', p.id)) < 500, 'Limite de 500 regras por projeto.', 409)
  await db.put('rule', p.id, row.id, row)
  await log(db, p.w, actor, 'Propôs regra', row.name)
  return row
}
export async function ruleImpact(db, p, ruleId) {
  const cases = []
  for await (const { value: issue } of db.scan('open', p.id)) {
    if ((issue.protectedBy || issue.ruleId) !== ruleId) continue
    cases.push({
      id: issue.id,
      title: issue.title,
      lastRun: issue.lastRun,
      last: issue.last,
      minimal: issue.minimal,
    })
  }
  return { cases, revision: hash(JSON.stringify([ruleId, cases])) }
}
export async function changeRule(db, ctx, p, b) {
  may(ctx, 'owner')
  const r = await db.get('rule', p.id, line(b.ruleId, 24))
  check(r, 'Regra não encontrada.', 404)
  const value = choice(b.status, ['archived', 'approved'])
  check(
    r.status !== value && r.status !== 'archived',
    'Crie nova versão para alterar uma regra arquivada.',
    409,
  )
  if (value === 'approved' && r.discovery && r.supersedes) {
    const base = await db.get('rule', p.id, r.supersedes)
    check(
      base?.status === 'approved' && b.impact !== undefined,
      'Confira novamente a versão e os casos afetados antes de aprovar a substituição.',
      409,
    )
  }
  if (b.impact !== undefined) {
    const impact = await ruleImpact(db, p, value === 'approved' ? r.supersedes : r.id)
    check(
      impact.revision === b.impact,
      'Os casos afetados mudaram. Confira novamente antes de confirmar.',
      409,
    )
  }
  if (value === 'approved') {
    if (r.incident)
      check(await incidentActive(db, p, r.incident), 'A fonte obrigatória ficou indisponível.', 409)
    if (r.supersedes) {
      const old = await db.get('rule', p.id, r.supersedes)
      if (old && old.status === 'approved') {
        old.status = 'archived'
        old.replacedBy = r.id
        await db.put('rule', p.id, old.id, old)
      }
    }
    check((await approved(db, p)).length < 25, 'Limite de 25 regras aprovadas simultâneas.', 409)
  }
  if (value === 'approved' || r.status === 'approved') await changePolicy(db, p)
  r.status = value
  r.reviewer = ctx.actor
  r.reviewed = now()
  await log(db, p.w, ctx.actor, value === 'approved' ? 'Aprovou regra' : 'Arquivou regra', r.name)
  return db.put('rule', p.id, r.id, r)
}
export async function approved(db, p) {
  return (await db.list('rule', p.id)).filter((r) => r.status === 'approved')
}
export function reportOf(value) {
  try {
    object(value, 50000)
    const { format, rule, unit, expected, branches, rows, commits, repeat, contract, ruleRevision, sequences } = value
    const r = validate({
      format,
      rule,
      unit,
      expected,
      branches,
      ...(contract !== undefined && { contract }),
      ...(repeat !== undefined && { repeat: integer(repeat, 1, 5) }),
      ...(sequences !== undefined && { commits, sequences }),
      ...(ruleRevision !== undefined && { ruleRevision }),
      rows: rows.map(({ mask, value, error }) => {
        check(value === null || error == null, 'Medição com valor e erro simultâneos.', 422)
        return value === null ? { mask, value, error } : { mask, value }
      }),
    })
    if (r.format === 'contraprova/1') r.format = FORMAT
    if (commits) {
      check(
        Array.isArray(commits) &&
          commits.length === branches.length + 1 &&
          commits.every((v) => typeof v === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v)),
        'Hashes inválidos.',
      )
      r.commits = commits
    }
    return r
  } catch {
    check(false, 'Relatório inválido. Confira o formato, a regra e os subconjuntos.', 422)
  }
}
async function metric(db, p, name, delta) {
  const key = hash(name)
  const stats = (await db.get('metric', p.id, key)) || {
    name,
    runs: 0,
    failures: 0,
    repair: 0,
    spend: 0,
    generations: 0,
    input: 0,
    output: 0,
    unknown: 0,
  }
  for (const [k, v] of Object.entries(delta)) stats[k] += v
  return db.put('metric', p.id, key, stats)
}
export async function record(db, p, actor, b, job = null) {
  const source = job ? 'worker' : 'upload'
  const seq = await nextSequence(db, p.id)
  const report = reportOf(b.report),
    s = analyze(report)
  // A reserva define o plano. Nunca aceitar contagens ou lacunas declaradas pelo executor.
  let coverage
  if (job || s.unknown.length) {
    const plan = job && (job.coverage ?? planCoverage(report.branches.length))
    try {
      coverage = coverageResult(plan, report, s)
    } catch (error) {
      check(false, error.message, 422)
    }
  }
  const rule = b.ruleId ? await db.get('rule', p.id, line(b.ruleId, 24)) : null
  if (rule?.incident) check(job, 'A reprodução exige uma medição do executor.', 409)
  if (b.ruleId || report.contract)
    check(
      rule && (source === 'worker' || rule.status === 'approved') && matchesRule(report, rule),
      'Relatório incompatível com a regra.',
      409,
    )
  const agents = report.branches.map((v, i) => line(b.agents?.[i] || 'Sem identificação', 85))
  const row = {
    id: id(),
    at: now(),
    actor,
    ruleId: rule?.id || null,
    title: report.rule,
    report,
    ...(coverage && { coverage }),
    agents,
    source,
    scope: scopeFor(p, rule, report, job, b.adapter, b.parents),
    started: job ? job.started : seq,
    summary: {
      status: s.status,
      comparison: s.comparison,
      minimal: s.minimal.map(code),
      pending: s.pending,
      passed: s.passed,
      count: s.count,
      rollout: s.rollout,
      unknown: s.unknown.length,
      finalPassed: s.finalPassed,
    },
    pr: b.pr ?? null,
    job: job?.id || null,
    totalCents: integer(b.totalCents ?? 0, 0, 1e9),
    repairCents: integer(b.repairCents ?? 0, 0, 1e9),
  }
  const names = [...new Set(agents)],
    involved = new Set(s.minimal.flatMap((m) => indices(m).map((i) => agents[i])))
  for (const [i, name] of names.entries()) {
    const split = (amount) => Math.floor(amount / names.length) + Number(i < amount % names.length)
    await metric(db, p, name, {
      runs: 1,
      failures: Number(involved.has(name)),
      spend: split(row.totalCents),
      repair: split(row.repairCents),
    })
  }
  if (s.comparison === 'regression') {
    const protection = rule?.incident && (await incidentOccurrence(db, p, rule, row))
    if (!rule?.incident || protection) await addOccurrence(db, p.id, row, s, seq, { protection })
  }
  await log(db, p.w, actor, 'Mediu ' + s.status, report.rule)
  return db.put('run', p.id, row.id, row)
}
export async function regression(db, ctx, p, b) {
  may(ctx)
  choice(b.action, ['protect', 'resolve', 'map', 'equivalent', 'dismiss'])
  if (b.action !== 'protect') return resolveCase(db, ctx, p, b)
  const issue = await db.get('finding', p.id, line(b.issueId, 24))
  check(issue?.status === 'open', 'Regressão não está aberta.', 409)
  const run = await db.get('run', p.id, issue.lastRun)
  check(!issue.reviewRequired, 'Histórico exige revisão.', 409)
  check(!issue.protectedBy, 'Já existe uma proteção para este caso.', 409)
  const rule = issue.ruleId ? await db.get('rule', p.id, issue.ruleId) : null
  if (rule && rule.status === 'approved') issue.protectedBy = rule.id
  else {
    const draft = await createRule(
      db,
      p,
      ctx.actor,
      {
        name: run.title,
        expected: run.report.expected,
        contract: run.report.contract,
        unit: run.report.unit,
        input: rule?.input || object(b.input),
        description: 'Reprodução da divergência ' + run.id + '. ' + (rule?.description || ''),
      },
      { from: run.id },
    )
    issue.protectedBy = draft.id
    if (!issue.ruleId) issue.scope.contract = contractOf(draft)
  }
  await db.put('open', p.id, issue.key, issue)
  await log(db, p.w, ctx.actor, 'Vinculou regressão à regra', issue.title)
  return db.put('finding', p.id, issue.id, issue)
}
export async function manualAudit(db, ctx, p, b) {
  may(ctx)
  const diff = str(b.diff, 140000)
  const review = {
    id: id(),
    title: line(b.title || 'Revisão manual', 160),
    at: now(),
    ...audit(parseDiff(diff)),
  }
  await charge(db, ctx.ws)
  await log(db, p.w, ctx.actor, 'Auditou mudanças de testes', review.title)
  return db.put('review', p.id, review.id, review)
}
export async function propose(store, env, p, actor, prompt, fetcher, source) {
  env = aiEnv(env, await store.tx((db) => db.get('space', '', p.w)))
  const knowledge = await store.tx(async (db) =>
    (await approved(db, p))
      .filter((r) => !r.contract)
      .slice(0, 15)
      .map(({ name, expected, unit, description }) => ({
        name,
        expected,
        unit,
        description: description.slice(0, 180),
      })),
  )
  const a = await generate(env, p, { adapter: p.spec, knowledge, request: prompt }, fetcher)
  return store.tx(async (db) => {
    const row = await createRule(db, p, actor, a.rule, { suggestion: a.fix, usage: a.usage, source })
    await metric(db, p, a.usage.model, {
      generations: 1,
      spend: a.usage.cents || 0,
      unknown: Number(a.usage.cents === null),
      input: a.usage.inputTokens,
      output: a.usage.outputTokens,
    })
    return row
  })
}
