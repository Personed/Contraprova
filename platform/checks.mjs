import { hash, now } from './common.mjs'
import { nextSequence } from './evidence.mjs'

export function policyOf(p) {
  return {
    base: p.base,
    parallel: p.parallel,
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

// O identificador do lote é (projeto, PR alvo). A geração é monotônica no projeto,
// mesmo após fechamento, mudança A → B → A ou nova conexão ao repositório.
export async function refreshBatch(db, p, pr, reason, remove = false) {
  const old = await batchOf(db, p, pr)
  if (old) {
    if (old.pending) await db.remove('task', '', old.pending)
    if (old.checkId) await retireCheck(db, p, old.checkId)
    if (old.jobId) {
      const job = await db.get('job', p.id, old.jobId)
      if (job) {
        job.invalidated = now()
        job.note = reason
        if (['running', 'waiting'].includes(job.status)) {
          job.status = 'canceled'
          job.finished = job.invalidated
          delete job.lease
          delete job.until
          await db.remove('queue', p.id, job.id)
        }
        await db.put('job', p.id, job.id, job)
      }
      await db.remove('task', '', old.jobId)
    }
  }
  if (remove) {
    await db.remove('checkBatch', p.id, String(pr))
    return
  }
  const generation = await nextSequence(db, p.id)
  const id = hash(JSON.stringify([p.id, p.github.repoId, pr, generation]))
  await saveBatch(db, p, { pr, generation, pending: id })
  await db.put('task', '', id, {
    id,
    type: 'pr',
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
  return batch?.generation === c.generation && batch.checkId === c.checkId && batch.jobId === job.id
}
