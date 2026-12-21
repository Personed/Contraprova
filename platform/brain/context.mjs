import { integer, requireThat as check } from '../common.mjs'
import { contractOf } from '../evidence.mjs'

// Cada coleção é ordenada e limitada no banco. Nunca devolvemos linhas inteiras ao cliente.
const rules = `SELECT i.body FROM cp_items i
 JOIN cp_items p ON p.kind='project' AND p.scope=$1 AND p.id=$2
 WHERE i.kind='rule' AND i.scope=p.id AND i.body::json->>'status'='approved'
 ORDER BY i.stamp DESC,i.id DESC`
const cases = `SELECT i.body FROM cp_items i
 JOIN cp_items p ON p.kind='project' AND p.scope=$1 AND p.id=$2
 WHERE i.kind='finding' AND i.scope=p.id AND i.body::json->'scope'->>'project'=p.id
 ORDER BY i.stamp DESC,i.id DESC`
const runs = `SELECT i.body FROM cp_items i
 JOIN cp_items p ON p.kind='project' AND p.scope=$1 AND p.id=$2
 WHERE i.kind='run' AND i.scope=p.id AND i.body::json->'scope'->>'project'=p.id
 ORDER BY i.stamp DESC,i.id DESC`
const decisions = `SELECT id,author,revision,content AS text,supersedes_id AS supersedes
 FROM brain_decisions WHERE workspace_id=$1 AND project_id=$2 ORDER BY created_at DESC,id DESC`
const tasks = `SELECT id AS "taskId",decision_id AS "decisionId",title,status,version,progress,priority
 FROM brain_tasks WHERE workspace_id=$1 AND project_id=$2 ORDER BY created_at DESC,id DESC`
const locks = `SELECT task_id AS "taskId",holder,generation,expires_at AS "expiresAt"
 FROM brain_locks WHERE workspace_id=$1 AND project_id=$2 AND expires_at>clock_timestamp()
 ORDER BY expires_at,task_id`
const checkpoints = `SELECT id,task_id AS "taskId",decision_id AS "decisionId",author,revision,generation,progress,summary
 FROM brain_checkpoints WHERE workspace_id=$1 AND project_id=$2 ORDER BY created_at DESC,id DESC`
const proofs = `SELECT b.id,b.author,b.decision_id AS "decisionId",d.revision,
 b.checkpoint_id AS "checkpointId",c.revision AS "checkpointRevision",c.task_id AS "taskId",
 b.run_id AS "runId",b.run_revision AS "runRevision",b.rule_id AS "ruleId",
 b.rule_revision AS "ruleRevision",b.case_id AS "caseId",b.case_revision AS "caseRevision",r.body
 FROM brain_proofs b
 JOIN brain_decisions d ON d.workspace_id=b.workspace_id AND d.project_id=b.project_id AND d.id=b.decision_id
 LEFT JOIN brain_checkpoints c ON c.workspace_id=b.workspace_id AND c.project_id=b.project_id
   AND c.id=b.checkpoint_id AND c.decision_id=b.decision_id
 LEFT JOIN cp_items r ON r.kind='run' AND r.scope=b.project_id AND r.id=b.run_id
 WHERE b.workspace_id=$1 AND b.project_id=$2 ORDER BY b.created_at DESC,b.id DESC`

function official({ body, ...link }, projectId) {
  const run = JSON.parse(body)
  link.runRevision = Number(link.runRevision)
  if (link.caseRevision !== null) link.caseRevision = Number(link.caseRevision)
  check(
    run?.id === link.runId &&
      run.scope?.project === projectId &&
      run.ruleId === link.ruleId &&
      run.started === link.runRevision &&
      run.scope.contract === link.ruleRevision &&
      run.summary?.status,
    'Referência de prova indisponível.',
    409,
  )
  return { ...link, status: run.summary.status, reviewPath: '/#execucoes/' + projectId + '/' + link.runId }
}

export async function getProjectContext(
  { project, rows, search, getTask },
  { limit = 10, offset = 0, text, embedding, taskId },
) {
  integer(limit, 1, 25)
  integer(offset, 0, 10000)
  const truncated = {}
  const result = { project: { id: project.id, name: project.name }, page: { limit, offset, truncated } }
  if (taskId !== undefined) result.selectedTask = await getTask(taskId)
  if (text !== undefined || embedding !== undefined) {
    const hits = await search({ text, embedding, limit, offset })
    result.matches = hits.items
    truncated.matches = hits.truncated
  }
  async function page(name, sql, select = (r) => r) {
    const items = await rows(sql + ' LIMIT $3 OFFSET $4', [limit + 1, offset])
    truncated[name] = items.length > limit
    result[name] = items.slice(0, limit).map(select)
  }
  await page('rules', rules, ({ body }) => {
    const rule = JSON.parse(body)
    const { id, name, input, expected, description, unit } = rule
    return { id, name, input, expected, description, unit, ruleRevision: contractOf(rule) }
  })
  await page('cases', cases, ({ body }) => {
    const {
      id,
      title,
      status,
      protectedBy,
      resolution,
      ruleId,
      sequence,
      lastRun,
      resolvedBy,
      requiredSource,
      reviewRequired,
    } = JSON.parse(body)
    return {
      id,
      title,
      status,
      ruleId: resolution?.ruleId || protectedBy || ruleId,
      ...(lastRun && { reviewPath: '/#execucoes/' + project.id + '/' + lastRun }),
      caseRevision: sequence,
      lastRun,
      resolvedBy,
      requiredSource,
      reviewRequired,
    }
  })
  await page('runs', runs, ({ body }) => {
    const { id, at, ruleId, scope, started, summary, source } = JSON.parse(body)
    return {
      id,
      at,
      ruleId,
      ruleRevision: scope.contract,
      reviewPath: '/#execucoes/' + project.id + '/' + id,
      runRevision: started,
      status: summary.status,
      source,
    }
  })
  await page('decisions', decisions)
  await page('tasks', tasks)
  await page('locks', locks)
  await page('checkpoints', checkpoints)
  await page('proofs', proofs, (row) => official(row, project.id))
  return result
}
