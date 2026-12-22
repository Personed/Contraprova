import { invalidateVerification } from './checks.mjs'
import { touchesVerification } from '../lib/audit.mjs'
import { testFile } from '../lib/audit-context.mjs'
import { encrypt, decrypt, hash, id, integer, line, log, may, requireThat as check } from './common.mjs'

const expired = 'Proposta expirada, interrompida ou alterada.'
const scope = (p) => p.w + '/' + p.id
const load = (db, p) => db.get('repairPolicy', scope(p), 'current')
const save = (db, policy) => db.put('repairPolicy', policy.w + '/' + policy.p, 'current', policy)
const taskId = (policy) => 'repair:' + policy.id
const recipient = (db, p, agent) => db.get('mcpAgent', scope(p), agent)
const source =
  /^(?:src|app)\/(?:[a-zA-Z0-9][\w-]*\/){0,7}[a-zA-Z0-9][\w-]*\.(?:[cm]?js|jsx|tsx?|py|rs|go|java|kt|rb|php)$/
const reserved =
  /test|spec|adapter|counter|fixture|snapshot|verif|validat|rule|regra|contract|policy|assert|probe|runner|worker|matrix|evidence|benchmark|audit|checks?\b|secret|credential|config|migrat|schema|hook|coverage|measurement|inspection|sandbox|replay/i

async function verifyFiles(db, p, paths) {
  check(
    Array.isArray(paths) && paths.length >= 1 && paths.length <= 8 && new Set(paths).size === paths.length,
    'Escolha de um a oito arquivos distintos.',
  )
  for (const path of paths)
    check(
      line(path, 180) === path && source.test(path) && !reserved.test(path) && !testFile.test(path),
      'Somente arquivos de aplicação explícitos, sem testes ou verificadores.',
    )
  for await (const { value: rule } of db.scan('rule', p.id))
    check(
      !paths.includes(rule.discovery?.test) && !paths.includes(rule.input?.test),
      'Arquivo vinculado a uma regra.',
      409,
    )
}

export function sameBinding(p, policy) {
  return (
    p?.id === policy.p &&
    p.w === policy.w &&
    p.base === policy.base &&
    p.github?.repoId === policy.repoId &&
    p.github.install === policy.install &&
    p.github.repo === policy.repo
  )
}

async function active(db, p, policy) {
  if (!policy?.enabled || !sameBinding(p, policy)) return false
  const token = await recipient(db, p, policy.agent)
  const at = (await db.clock()).getTime()
  return (
    token?.access === 'handoff' &&
    token.id === policy.recipient &&
    Date.parse(token.expiresAt) > at &&
    Date.parse(policy.expiresAt) > at
  )
}

// O mesmo registro limita todos os processos. Parar invalida a geração, inclusive durante um POST.
export async function stopRepairs(db, p, actor, recipientId) {
  const policy = await load(db, p)
  if (policy?.enabled && policy.w === p.w && (!recipientId || recipientId === policy.recipient)) {
    await invalidateVerification(db, p)
    policy.enabled = false
    const q = policy.proposal
    if (q) {
      delete q.sealed
      if (['pending', 'publishing'].includes(q.status)) q.status = 'stopped'
    }
    await save(db, policy)
    const task = await db.get('task', '', taskId(policy))
    if (task && !task.claim) await db.put('task', '', task.id, task, 0)
    await log(db, p.w, actor, 'Interrompeu propostas', p.id + '/' + policy.id)
  }
  return { enabled: false }
}

export async function configureRepairs(db, ctx, p, b, env) {
  may(ctx, 'owner')
  if (b.action === 'stop') return stopRepairs(db, p, ctx.actor)
  check(
    db.brain && /^[a-f0-9]{64}$/i.test(env.ENCRYPTION_KEY || ''),
    'Configure PostgreSQL e a chave de proteção.',
    409,
  )
  check(
    b.action === 'enable' &&
      b.approval === 'owner' &&
      Object.keys(b).every((k) =>
        [
          'project',
          'action',
          'repo',
          'agent',
          'paths',
          'approval',
          'maxAttempts',
          'maxCostCents',
          'ttlSeconds',
        ].includes(k),
      ),
    'Exija aprovação do titular para cada proposta.',
  )
  check(
    p.github && p.github.repo === b.repo && !p.base.startsWith('counter/fix-'),
    'Vínculo do GitHub divergente.',
    409,
  )
  check(!(await active(db, p, await load(db, p))), 'Interrompa a política anterior antes de substituir.', 409)
  const agent = line(b.agent, 64)
  const target = await recipient(db, p, agent)
  const clock = (await db.clock()).getTime()
  check(
    target?.access === 'handoff' && Date.parse(target.expiresAt) > clock,
    'Escolha um token de recebimento ativo.',
    409,
  )
  await verifyFiles(db, p, b.paths)
  const policy = {
    id: id(),
    enabled: true,
    w: p.w,
    p: p.id,
    ...p.github,
    base: p.base,
    agent,
    recipient: target.id,
    paths: b.paths,
    approval: 'owner',
    maxAttempts: integer(b.maxAttempts, 1, 5),
    attempts: 0,
    maxCostCents: integer(b.maxCostCents, 0, 100000),
    spentCents: 0,
    expiresAt: new Date(
      Math.min(clock + integer(b.ttlSeconds, 60, 3600) * 1000, Date.parse(target.expiresAt)),
    ).toISOString(),
  }
  await stopRepairs(db, p, ctx.actor)
  await save(db, policy)
  const task = {
    id: taskId(policy),
    type: 'repairCleanup',
    w: p.w,
    p: p.id,
    policyId: policy.id,
    attempts: 0,
  }
  await db.put('task', '', task.id, task, Date.parse(policy.expiresAt))
  await log(db, p.w, ctx.actor, 'Autorizou propostas', p.id + '/' + policy.id + '/' + agent)
  return { enabled: true, id: policy.id }
}

// Após a publicação é a política do projeto que governa a verificação.
// A reserva de transferência pode ter sido devolvida pelo autor.
export async function activeDraft(db, p) {
  const policy = await load(db, p)
  if (policy?.proposal?.status === 'draft' && (await active(db, p, policy))) return policy
}

export async function repairAccess(db, identity) {
  const p = await db.tokenProject({ w: identity.workspaceId, p: identity.projectId })
  if (!p) return
  const policy = await load(db, p)
  if (policy?.agent === identity.agent && (await active(db, p, policy))) return { p, policy }
}

const aad = (policy, q) => [policy.w, policy.p, policy.id, q.id, q.digest].join('/')
const unpack = (key, policy, q) => JSON.parse(decrypt(key, aad(policy, q), q.sealed))

export async function repairView(db, p, key) {
  const policy = await load(db, p)
  if (!(await active(db, p, policy)))
    return {
      enabled: false,
      ...(policy && sameBinding(p, policy) && { attempts: policy.attempts, spentCents: policy.spentCents }),
    }
  const {
    enabled,
    agent,
    paths,
    attempts,
    maxAttempts,
    maxCostCents,
    spentCents,
    expiresAt,
    proposal: q,
  } = policy
  const view = { enabled, agent, paths, attempts, maxAttempts, maxCostCents, spentCents, expiresAt }
  if (q) {
    const { id, digest, status, head, path, pr, costCents, number, branch, commit, until } = q
    view.proposal = { id, digest, status, head, path, pr, costCents, number, branch, commit, until }
    if (status === 'pending' && Date.parse(until) > (await db.clock()).getTime()) {
      try {
        Object.assign(view.proposal, unpack(key, policy, q))
      } catch {
        view.proposal.unreadable = true
      }
    }
  }
  return view
}

// Só a transferência reproduzida fornece o PR, a base e a prova. Nenhuma referência vem de texto livre.
async function origin(brain, uri, head) {
  const result = await brain.proposalSource(uri)
  const participant = result?.plan.heads.find((h) => h.sha === head)
  check(
    Number.isSafeInteger(participant?.pr) && participant.pr > 0,
    'Reproduza um caso com PR participante e reserva válida.',
    409,
  )
  const { item } = result
  return {
    pr: participant.pr,
    sourceJob: result.plan.sourceJob,
    caseId: item.proof.caseId,
    runId: item.proof.runId,
    ruleId: item.proof.ruleId,
    baseSha: item.commits[0],
    ruleRevision: item.proof.ruleRevision,
    until: item.expiresAt,
  }
}

export async function submitRepair(db, brain, { p, policy }, args, key) {
  const { uri, head, path, before, after, costCents } = args
  check(policy.paths.includes(path), 'Arquivo fora da política.', 403)
  await verifyFiles(db, p, [path])
  integer(costCents, 0, 100000)
  for (const text of [before, after])
    check(
      typeof text === 'string' &&
        text.trim() &&
        Buffer.byteLength(text) <= 4096 &&
        !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|-----BEGIN .*PRIVATE KEY|(?:gh[pousr]_|sk_live_|rk_live_|whsec_)\w+/.test(
          text,
        ),
      'Trecho inválido ou sensível.',
    )
  check(!touchesVerification(before) && !touchesVerification(after), 'Não altere as verificações.')
  check(before !== after, 'A proposta não altera o trecho.')
  const proof = await origin(brain, uri, head)
  check(await active(db, p, policy), expired, 409)
  const digest = hash(JSON.stringify([policy.id, uri, head, path, before, after, costCents, proof]))
  const old = policy.proposal
  if (old && ['pending', 'publishing', 'draft'].includes(old.status)) {
    check(old.digest === digest, 'Já existe uma proposta em andamento.', 409)
    return { id: old.id, digest, status: old.status }
  }
  check(
    policy.attempts < policy.maxAttempts && policy.spentCents + costCents <= policy.maxCostCents,
    'Orçamento de propostas esgotado.',
    429,
  )
  const q = { id: id(), digest, uri, head, path, costCents, ...proof, status: 'pending' }
  q.sealed = encrypt(key, aad(policy, q), JSON.stringify({ before, after }))
  policy.attempts++
  policy.spentCents += costCents
  policy.proposal = q
  await save(db, policy)
  await log(db, p.w, policy.agent, 'Propôs correção', p.id + '/' + q.id + '/' + digest)
  return { id: q.id, digest, status: q.status }
}

async function verify(db, p, policy, q) {
  check(await active(db, p, policy), expired, 409)
  await verifyFiles(db, p, [q.path])
  check(policy.paths.includes(q.path), expired, 409)
  const brain = await db.brain({ workspaceId: p.w, projectId: p.id, role: 'handoff', agent: policy.agent })
  const proof = await origin(brain, q.uri, q.head)
  check(
    Object.keys(proof).every((field) => q[field] === proof[field]) &&
      Date.parse(policy.expiresAt) > (await db.clock()).getTime(),
    expired,
    409,
  )
}

export async function reviewRepair(db, ctx, p, b, key) {
  may(ctx, 'owner')
  const policy = await load(db, p)
  const q = policy?.proposal
  check(q?.status === 'pending' && q.id === b.id && q.digest === b.digest && policy.w === p.w, expired, 409)
  const approve = b.action === 'approve'
  check(approve || b.action === 'reject', 'Decisão inválida.')
  let patch
  if (approve) {
    await verify(db, p, policy, q)
    patch = unpack(key, policy, q)
  }
  delete q.sealed
  q.status = approve ? 'publishing' : 'rejected'
  await save(db, policy)
  await log(
    db,
    p.w,
    ctx.actor,
    approve ? 'Aprovou rascunho' : 'Recusou proposta',
    p.id + '/' + q.id + '/' + q.digest,
  )
  if (approve) return { policy, patch }
}

// O GitHub fica fora das transações. Revalidar em cada escrita e registrar a coleta antes de criar a ref.
export async function guardPublication(db, policy, record) {
  const p = await db.tokenProject(policy)
  const current = p && (await load(db, p))
  const q = current?.proposal
  check(
    current?.id === policy.id &&
      q?.status === 'publishing' &&
      q.id === policy.proposal.id &&
      q.digest === policy.proposal.digest,
    expired,
    409,
  )
  await verify(db, p, current, q)
  if (record) {
    const task = await db.get('task', '', taskId(policy))
    check(task && !task.claim, expired, 409)
    task.remote = record
    await db.put('task', '', task.id, task, Date.parse(policy.expiresAt))
    if (record.number) {
      const { number, branch, commit, tree, target, contentHash } = record
      Object.assign(q, { number, branch, commit, tree, target, contentHash, status: 'draft' })
      await save(db, current)
      await log(db, p.w, 'GitHub', 'Abriu rascunho', q.id + '/' + record.number)
    }
  }
}

export async function publicationFailed(db, policy, record) {
  const current = await load(db, { w: policy.w, id: policy.p })
  if (
    current?.id === policy.id &&
    current.proposal?.id === policy.proposal.id &&
    current.proposal.status === 'publishing'
  ) {
    current.proposal.status = 'failed'
    await save(db, current)
  }
  if (record) {
    const task = {
      id: 'repair-failed:' + policy.proposal.id,
      type: 'repairCleanup',
      w: policy.w,
      p: policy.p,
      remote: record,
      attempts: 0,
    }
    await db.put('task', '', task.id, task, 0)
    const expiry = await db.get('task', '', taskId(policy))
    if (expiry && !expiry.claim && expiry.remote?.branch === record.branch) {
      delete expiry.remote
      await db.put(
        'task',
        '',
        expiry.id,
        expiry,
        current?.enabled && current.id === policy.id ? Date.parse(policy.expiresAt) : 0,
      )
    }
  }
  await log(db, policy.w, 'GitHub', 'Falha ao publicar proposta', policy.proposal.id)
}

export async function expireRepairs(db, task) {
  const p = await db.tokenProject(task)
  if (!p) return
  const policy = await load(db, p)
  if (policy && policy.id === task.policyId) await stopRepairs(db, p, 'Prazo')
  return p
}
