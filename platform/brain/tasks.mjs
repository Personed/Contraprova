import { attach } from './proofs.mjs'
import { id, integer, line, requireThat as check, str } from '../common.mjs'
import { lockedTask, replayLease } from './locks.mjs'
import { latestCheckpoint, vectorArgs } from './memory.mjs'

export function tasks(ctx) {
  const { command, agent, rows, one } = ctx

  function createTask(input) {
    return command('createTask', input, ['decisionId', 'title', 'priority', 'dependencies'], async (data) => {
      const title = line(data.title, 240)
      const priority = integer(data.priority ?? 0, -1000, 1000)
      const decisionId = line(data.decisionId, 24)
      const decision = await one(
        'SELECT id FROM brain_decisions WHERE workspace_id=$1 AND project_id=$2 AND id=$3',
        [decisionId],
      )
      check(decision, 'Decisão não encontrada.', 404)

      // Como o ID nasce só depois da validação, cada dependência aponta para uma tarefa anterior.
      const dependencies = data.dependencies === undefined ? [] : data.dependencies
      check(Array.isArray(dependencies) && dependencies.length <= 100, 'Lista de dependências inválida.')
      if (dependencies.length) {
        for (const dep of dependencies) check(line(dep, 24) === dep, 'Dependência inválida.')
        const found = await one(
          `SELECT count(*)::integer AS total FROM brain_tasks
           WHERE workspace_id=$1 AND project_id=$2 AND id=ANY($3::text[])`,
          [dependencies],
        )
        check(found.total === dependencies.length, 'Dependência inexistente ou duplicada.', 409)
      }
      const task = await one(
        `INSERT INTO brain_tasks (workspace_id,project_id,id,decision_id,title,priority)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id AS "taskId", decision_id AS "decisionId", status,version`,
        [id(), decisionId, title, priority],
      )
      if (dependencies.length)
        await rows(
          `INSERT INTO brain_dependencies (workspace_id,project_id,task_id,requires_id)
           SELECT $1,$2,$3,unnest($4::text[])`,
          [task.taskId, dependencies],
        )
      return task
    })
  }

  async function getTask(taskId) {
    const task = await one(
      `SELECT t.id AS "taskId", t.decision_id AS "decisionId", t.title, t.priority, t.status, t.version,
              t.progress, l.holder, l.generation, l.expires_at AS "expiresAt",
              ARRAY(SELECT requires_id FROM brain_dependencies
                    WHERE workspace_id=$1 AND project_id=$2 AND task_id=t.id ORDER BY requires_id) AS dependencies
       FROM brain_tasks t LEFT JOIN brain_locks l ON l.workspace_id=t.workspace_id AND l.project_id=t.project_id
         AND l.task_id=t.id AND l.expires_at>clock_timestamp()
       WHERE t.workspace_id=$1 AND t.project_id=$2 AND t.id=$3`,
      [line(taskId, 24)],
    )
    check(task, 'Tarefa não encontrada.', 404)
    task.expiresAt = task.expiresAt?.toISOString() ?? null
    task.checkpoint = await latestCheckpoint(one, task.taskId)
    return task
  }

  function checkpoint(input) {
    return command(
      'checkpoint',
      input,
      ['taskId', 'decisionId', 'version', 'generation', 'progress', 'summary', 'embedding', 'proof'],
      async (data) => {
        const summary = str(data.summary, 8000)
        const progress = integer(data.progress, 0, 100)
        const embedding = vectorArgs(data.embedding)
        const task = await lockedTask(ctx, data)
        check(task.decisionId === data.decisionId, 'Decisão incompatível com a tarefa.', 409)
        const saved = await one(
          `INSERT INTO brain_checkpoints
             (workspace_id,project_id,id,task_id,decision_id,revision,author,generation,
              progress,summary,embedding,model,dimensions)
           SELECT $1,$2,$3,task_id,$5,$6,holder,generation,$9,$10,$11,$12,$13
           FROM brain_locks WHERE workspace_id=$1 AND project_id=$2 AND task_id=$4
             AND holder=$7 AND generation=$8 AND expires_at>clock_timestamp()
           RETURNING id,task_id AS "taskId",decision_id AS "decisionId",revision,author,generation,progress`,
          [
            id(),
            data.taskId,
            task.decisionId,
            task.version + 1,
            agent,
            task.generation,
            progress,
            summary,
            ...embedding,
          ],
        )
        check(saved, 'Reserva expirada.', 409)
        const changed = await one(
          `UPDATE brain_tasks SET version=version+1,progress=$4
           WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND version=$5 RETURNING version`,
          [data.taskId, progress, task.version],
        )
        check(changed, 'Versão desatualizada da tarefa.', 409)
        if (data.proof !== undefined) saved.proofId = await attach(ctx, data.proof, task.decisionId, saved.id)
        return { ...saved, version: changed.version }
      },
      (result) => replayLease(ctx, result),
    )
  }
  return { createTask, getTask, checkpoint }
}
