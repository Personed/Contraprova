import { integer, line, requireThat as check } from '../common.mjs'
import { latestCheckpoint } from './memory.mjs'

const eligible = `
  t.workspace_id=$1 AND t.project_id=$2 AND t.status <> 'done'
  AND NOT EXISTS (
    SELECT 1 FROM brain_locks l
    WHERE l.workspace_id=$1 AND l.project_id=$2 AND l.task_id=t.id AND l.expires_at>clock_timestamp()
  )
  AND NOT EXISTS (
    SELECT 1 FROM brain_dependencies d
    JOIN brain_tasks parent ON parent.workspace_id=d.workspace_id
      AND parent.project_id=d.project_id AND parent.id=d.requires_id
    WHERE d.workspace_id=$1 AND d.project_id=$2 AND d.task_id=t.id AND parent.status <> 'done'
  )`
const leaseFields = ['taskId', 'version', 'generation']
const stale = 'Reserva expirada, liberada ou substituída.'
const ttl = (seconds = 900) => integer(seconds, 1, 3600)

// Bloquear antes de conferir a identidade. Cada escrita revalida o prazo pelo relógio do PostgreSQL.
export async function lockedTask({ one, role, agent }, { taskId, generation, version }, complete = false) {
  check(line(taskId, 24) === taskId, 'Tarefa inválida.')
  const task = await one(
    `SELECT t.version, t.status, t.decision_id AS "decisionId", l.generation, l.holder
     FROM brain_tasks t JOIN brain_locks l
       ON l.workspace_id=t.workspace_id AND l.project_id=t.project_id AND l.task_id=t.id
     WHERE t.workspace_id=$1 AND t.project_id=$2 AND t.id=$3 FOR UPDATE OF t,l`,
    [taskId],
  )
  check(task?.status === 'in_progress' && task.generation === integer(generation, 1), stale, 409)
  check(task.version === integer(version, 1), 'Versão desatualizada da tarefa.', 409)
  check(task.holder === agent || (complete && role === 'reviewer'), 'Reserva de outro agente.', 403)
  return task
}

// A confirmação de uma reserva antiga não autoriza o detentor anterior após uma retomada.
export async function replayLease({ one, agent }, result) {
  if (result.idle) return
  const lock = await one(
    `SELECT holder, expires_at>clock_timestamp() AS active FROM brain_locks
     WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4`,
    [result.taskId, result.generation],
  )
  const released = result.status === 'done' || result.status === 'todo'
  check(lock && (released ? lock.holder === null : lock.holder === agent && lock.active), stale, 409)
}

export function reservations(ctx) {
  const { command, one, agent } = ctx
  const replay = (result) => replayLease(ctx, result)

  function claim(input) {
    return command(
      'claim',
      input,
      ['ttlSeconds'],
      async (data) => {
        const seconds = ttl(data.ttlSeconds)
        const candidate = await one(
          `SELECT t.id FROM brain_tasks t WHERE ${eligible}
         ORDER BY t.priority DESC,t.created_at,t.id LIMIT 1 FOR UPDATE OF t`,
        )
        if (!candidate) return { idle: true }
        const task = await one(
          `UPDATE brain_tasks t SET status='in_progress', version=version+1
         WHERE t.id=$3 AND ${eligible}
         RETURNING id AS "taskId", decision_id AS "decisionId", title, status, version, progress`,
          [candidate.id],
        )
        check(task, 'Tarefa indisponível.', 409)
        const lock = await one(
          `INSERT INTO brain_locks AS l (workspace_id,project_id,task_id,holder,generation,expires_at)
         VALUES ($1,$2,$3,$4,1,clock_timestamp()+$5 * interval '1 second')
         ON CONFLICT (workspace_id,project_id,task_id) DO UPDATE
           SET holder=excluded.holder, generation=l.generation+1, expires_at=excluded.expires_at
           WHERE l.holder IS NULL OR l.expires_at<=clock_timestamp()
         RETURNING holder,generation,expires_at`,
          [task.taskId, agent, seconds],
        )
        check(lock, 'Tarefa já reservada.', 409)
        return {
          ...task,
          checkpoint: await latestCheckpoint(one, task.taskId),
          holder: agent,
          generation: lock.generation,
          expiresAt: lock.expires_at.toISOString(),
        }
      },
      replay,
    )
  }

  function renew(input) {
    return command(
      'renew',
      input,
      [...leaseFields, 'ttlSeconds'],
      async (data) => {
        await lockedTask(ctx, data)
        const lock = await one(
          `UPDATE brain_locks SET expires_at=greatest(expires_at,clock_timestamp()+$6 * interval '1 second')
         WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4 AND holder=$5
           AND expires_at>clock_timestamp()
         RETURNING expires_at`,
          [data.taskId, data.generation, agent, ttl(data.ttlSeconds)],
        )
        check(lock, stale, 409)
        return {
          taskId: data.taskId,
          version: data.version,
          generation: data.generation,
          holder: agent,
          status: 'in_progress',
          expiresAt: lock.expires_at.toISOString(),
        }
      },
      replay,
    )
  }

  function finish(name, input) {
    const complete = name === 'complete'
    return command(
      name,
      input,
      leaseFields,
      async (data) => {
        await lockedTask(ctx, data, complete)
        const lock = await one(
          `UPDATE brain_locks SET holder=NULL,expires_at=NULL
         WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 AND generation=$4
           AND expires_at>clock_timestamp() RETURNING generation`,
          [data.taskId, data.generation],
        )
        check(lock, stale, 409)
        const task = await one(
          `UPDATE brain_tasks SET status=$4, version=version+1,
           progress=CASE WHEN $4='done' THEN 100 ELSE progress END
         WHERE workspace_id=$1 AND project_id=$2 AND id=$3
         RETURNING id AS "taskId", version, status, progress`,
          [data.taskId, complete ? 'done' : 'todo'],
        )
        return { ...task, generation: lock.generation, holder: null, expiresAt: null }
      },
      replay,
    )
  }

  return {
    claim,
    renew,
    release: (input) => finish('release', input),
    complete: (input) => finish('complete', input),
  }
}
