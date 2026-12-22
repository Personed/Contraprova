import { hash, now } from './common.mjs'
import { nextSequence } from './evidence.mjs'
import { queueComment } from './check-feedback.mjs'

export function policyOf(p) {
  return {
    base: p.base,
    parallel: p.parallel,
    ...(p.selection && { selection: hash(JSON.stringify(p.selection)) }),
    ...(p.coverage && { coverage: p.coverage }),
    // A ausência deste campo preserva o contrato dos lotes estritos já agendados.
    ...(p.checkScope === 'individual' && { checkScope: 'individual' }),
    blockAudit: p.blockAudit,
    requireRuns: p.requireRuns,
    spec: hash(p.spec || ''),
    runner: Boolean(p.workerHash),
    revision: p.checkRevision || 0,
  }
}

export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
export const batchOf = (db, p, pr) => db.get('checkBatch', p.id, String(pr))
export const saveBatch = (db, p, b) => db.put('checkBatch', p.id, String(b.pr), b)

export async function retireCheck(db, p, checkId) {
  const id = 'retire:' + p.id + ':' + checkId
  await db.put('task', '', id, {
    id,
    type: 'retire',
    p: p.id,
    w: p.w,
    repoId: p.github.repoId,
    install: p.github.install,
    checkId,
    attempts: 0,
  })
}

// A verificação tem Check e reserva próprios. Nunca atingir o Check normal do PR.
export async function invalidateVerification(db, p, sourceJob) {
  const scope = p.w + '/' + p.id
  const row = await db.get('verification', scope, 'current')
  if (!row || (sourceJob && row.sourceJob !== sourceJob) || row.invalidated) return
  row.invalidated = now()
  row.status = 'review'
  row.reason = 'stale'
  delete row.lease
  await db.put('verification', scope, 'current', row)
  const proof = await db.get('verificationProof', scope, row.id)
  if (proof) await db.put('verificationProof', scope, row.id, { ...proof, invalidated: row.invalidated })
  await db.remove('task', '', 'verify:' + row.id)
  if (row.checkId && p.github?.repoId === row.repoId && p.github.install === row.install)
    await retireCheck(db, p, row.checkId)
}

export async function releaseJob(db, job) {
  if (job.partition) {
    await db.remove('fragments', job.p, job.id)
    delete job.partition
  }
  delete job.lease
  delete job.until
  await db.remove('queue', job.p, job.id)
}

// A chave do lote combina o projeto com o PR alvo ou a posição na fila.
// A geração é monotônica no projeto,
// mesmo após fechamento, mudança A → B → A ou nova conexão ao repositório.
export async function refreshBatch(db, p, pr, reason, remove = false, replacement) {
  const old = await batchOf(db, p, pr)
  const group = replacement ?? old?.group
  if (old) {
    await queueComment(db, p, old, 'stale')
    if (old.pending) await db.remove('task', '', old.pending)
    if (old.checkId) await retireCheck(db, p, old.checkId)
    if (old.jobId) {
      await invalidateVerification(db, p, old.jobId)
      const job = await db.get('job', p.id, old.jobId)
      if (job) {
        job.invalidated = now()
        job.note = reason
        if (['running', 'waiting'].includes(job.status)) {
          job.status = 'canceled'
          job.finished = job.invalidated
          await releaseJob(db, job)
        }
        await db.put('job', p.id, job.id, job)
      }
      await db.remove('task', '', old.jobId)
    }
  }
  if (remove || (group && group.baseRef !== p.base)) {
    await db.remove('checkBatch', p.id, String(pr))
    return
  }
  const generation = await nextSequence(db, p.id)
  const id = hash(JSON.stringify([p.id, p.github.repoId, pr, generation, group]))
  await saveBatch(db, p, { pr, generation, pending: id, ...(group && { group }) })
  await db.put('task', '', id, {
    id,
    type: 'pr',
    ...(group && { group }),
    repoId: p.github.repoId,
    install: p.github.install,
    p: p.id,
    w: p.w,
    pr,
    generation,
    attempts: 0,
  })
}

export async function changePolicy(db, p) {
  p.checkRevision = (p.checkRevision || 0) + 1
  await db.put('project', p.w, p.id, p)
  if (!p.github) return
  for await (const { value: b } of db.scan('checkBatch', p.id))
    await refreshBatch(db, p, b.pr, 'Regras ou política alteradas.')
}

export async function currentJob(db, p, job) {
  const c = job?.checks
  if (
    !c?.generation ||
    job.invalidated ||
    !p?.github ||
    c.repoId !== p.github.repoId ||
    c.install !== p.github.install ||
    c.repo !== p.github.repo ||
    !same(c.policy, policyOf(p)) ||
    c.ref !== p.base ||
    c.base !== job.base ||
    !same(c.heads, job.heads) ||
    !same(c.rules, [...job.rules].sort())
  )
    return false
  const batch = await batchOf(db, p, c.pr)
  return (
    batch?.generation === c.generation &&
    batch.checkId === c.checkId &&
    batch.jobId === job.id &&
    same(batch.group, c.group) &&
    (!c.group || (c.group.sha === job.heads[0].sha && same(batch.heads, job.heads)))
  )
}

// Na primeira inicialização só reagendar trabalho que ainda estava em voo.
// Registrar o último Check já entregue para permitir sua invalidação futura.
export async function migrateChecks(db) {
  for await (const { value: job } of db.scan('job')) {
    const c = job.checks
    if (!c || c.generation) continue
    const p = await db.get('project', job.w, job.p)
    const pr = job.heads[0]?.pr
    const linked = pr && p?.github?.repoId === c.repoId
    const active = ['waiting', 'running'].includes(job.status)
    const publishing = await db.get('task', '', job.id)
    if (active || publishing) {
      await releaseJob(db, job)
      await db.remove('task', '', job.id)
      job.invalidated = now()
      if (active) {
        job.status = 'canceled'
        job.note = 'Atualização do formato de Check.'
        job.finished = job.invalidated
      }
      await db.put('job', job.p, job.id, job)
      if (linked) {
        await retireCheck(db, p, c.checkId)
        if (!(await batchOf(db, p, pr))?.pending)
          await refreshBatch(db, p, pr, 'Atualização do formato de Check.')
      }
    } else if (linked) {
      const previous = await batchOf(db, p, pr)
      if (!previous || (previous.legacyAt && previous.legacyAt < job.at)) {
        await saveBatch(db, p, {
          pr,
          legacyAt: job.at,
          jobId: job.id,
          checkId: c.checkId,
          heads: job.heads,
          base: job.base,
        })
      }
    }
  }
}
