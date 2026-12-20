import { attach } from './proofs.mjs'
import { id, integer, line, object, requireThat as check, str } from '../common.mjs'

export function vectorArgs(value) {
  if (value === undefined) return [null, null, null]
  object(value, 250000)
  check(
    Object.keys(value).every((field) => ['model', 'dimensions', 'values'].includes(field)),
    'Vetor inválido.',
  )
  const { model, dimensions, values } = value
  check(line(model, 100) === model, 'Modelo inválido.')
  integer(dimensions, 1, 16000)
  check(Array.isArray(values) && values.length === dimensions, 'Dimensão do vetor incompatível.')
  for (const n of values)
    check(Number.isFinite(n) && Number.isFinite(Math.fround(n)), 'Componente inválido do vetor.')
  return [JSON.stringify(values), model, dimensions]
}

export async function latestCheckpoint(one, taskId) {
  return (
    (await one(
      `SELECT id, task_id AS "taskId", decision_id AS "decisionId", revision,
            author, generation, progress, summary
       FROM brain_checkpoints WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3
       ORDER BY revision DESC LIMIT 1`,
      [taskId],
    )) ?? null
  )
}

export function memory(ctx) {
  const { command, agent, one, rows } = ctx
  function decide(input) {
    return command('decide', input, ['text', 'supersedes', 'embedding', 'proof'], async (data) => {
      const content = str(data.text, 8000)
      let revision = 1
      if (data.supersedes !== undefined) {
        const previous = await one(
          `SELECT revision FROM brain_decisions d WHERE workspace_id=$1 AND project_id=$2 AND id=$3
           AND NOT EXISTS (SELECT 1 FROM brain_decisions WHERE workspace_id=$1 AND project_id=$2 AND supersedes_id=d.id)`,
          [line(data.supersedes, 24)],
        )
        check(previous, 'Decisão ausente ou já substituída.', 409)
        revision = previous.revision + 1
      }
      const decision = await one(
        `INSERT INTO brain_decisions
           (workspace_id,project_id,id,author,content,revision,supersedes_id,embedding,model,dimensions)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING id, revision, author, supersedes_id AS supersedes`,
        [id(), agent, content, revision, data.supersedes ?? null, ...vectorArgs(data.embedding)],
      )
      if (data.proof !== undefined) decision.proofId = await attach(ctx, data.proof, decision.id)
      return decision
    })
  }

  async function search({ text, embedding, limit = 20, offset = 0 }) {
    const vector = embedding !== undefined
    check(vector !== (text !== undefined), 'Informe texto ou vetor.')
    integer(limit, 1, 100)
    integer(offset, 0, 10000)
    // Só avaliamos a distância sobre linhas compatíveis. A busca textual também funciona sem embeddings.
    const args = vector ? vectorArgs(embedding) : [line(text, 500)]
    const match = vector
      ? 'embedding IS NOT NULL AND model=$4 AND dimensions=$5'
      : "document @@ plainto_tsquery('simple', $3)"
    const score = vector ? 'embedding <-> $3::vector' : "ts_rank(document, plainto_tsquery('simple', $3))"
    const where = 'workspace_id=$1 AND project_id=$2 AND ' + match
    const results = await rows(
      `WITH hits AS (
         SELECT 'decision' AS kind, id, content AS text, revision, author, id AS "decisionId",
                NULL::text AS "taskId", ${score} AS score FROM brain_decisions WHERE ${where}
         UNION ALL
         SELECT 'checkpoint', id, summary, revision, author, decision_id, task_id, ${score}
           FROM brain_checkpoints WHERE ${where}
       )
       SELECT * FROM hits ORDER BY score ${vector ? 'ASC' : 'DESC'}, kind, id
       LIMIT $${args.length + 3} OFFSET $${args.length + 4}`,
      [...args, limit + 1, offset],
    )
    return { items: results.slice(0, limit), limit, offset, truncated: results.length > limit }
  }
  return { decide, search }
}
