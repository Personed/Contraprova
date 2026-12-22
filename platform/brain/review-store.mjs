// Os próprios casos formam o índice. Não copiar textos, decisões ou vereditos para um cache.
// Em caso de contradição, olhar apenas a última ocorrência lógica da regra.
const field = (pg, name) => (pg ? "(body::json->>'" + name + "')" : "json_extract(body,'$." + name + "')")
const key = (pg) => 'COALESCE(' + field(pg, 'protectedBy') + ',' + field(pg, 'ruleId') + ')'
const revision = (pg) => 'CAST(' + field(pg, 'sequence') + ' AS bigint)'

export async function indexReviews(client, pg, brain) {
  await client.query(`CREATE INDEX IF NOT EXISTS cp_review_rule ON cp_items
    (scope, (${key(pg)}), (${revision(pg)}) DESC, id DESC) WHERE kind='finding'`)
  if (brain)
    await client.query(`CREATE INDEX IF NOT EXISTS brain_review_links ON brain_proofs
    (workspace_id, project_id, rule_id, rule_revision, created_at DESC, id DESC)`)
}

export function reviewStore(rows, pg, brain) {
  async function latestCase(projectId, ruleId) {
    const [row] = await rows(
      `SELECT body FROM cp_items WHERE kind='finding' AND scope=$1
      AND ${key(pg)}=$2 ORDER BY ${revision(pg)} DESC, id DESC LIMIT 1`,
      [projectId, ruleId],
    )
    return row && JSON.parse(row.body)
  }
  async function reviewLinks(p, ruleId, contract, issue) {
    if (!brain) return []
    return rows(
      `SELECT d.id AS "decisionId", d.revision, left(d.content,320) AS text,
      b.id AS "proofId", b.run_id AS "runId", b.run_revision AS "runRevision"
      FROM brain_proofs b JOIN brain_decisions d ON d.workspace_id=b.workspace_id
        AND d.project_id=b.project_id AND d.id=b.decision_id
      WHERE b.workspace_id=$1 AND b.project_id=$2 AND b.rule_id=$3 AND b.rule_revision=$4
      AND (b.case_id IS NULL OR (b.case_id=$5 AND b.case_revision=$6))
      AND ($5::text IS NULL OR b.run_id IN ($7,$8))
      AND NOT EXISTS (SELECT 1 FROM brain_decisions newer
        WHERE newer.workspace_id=d.workspace_id AND newer.project_id=d.project_id
          AND newer.supersedes_id=d.id)
      ORDER BY b.created_at DESC, b.id DESC LIMIT 3`,
      [
        p.w,
        p.id,
        ruleId,
        contract,
        issue?.id ?? null,
        issue?.sequence ?? null,
        issue?.lastRun ?? null,
        issue?.resolvedBy ?? null,
      ],
    )
  }
  return { latestCase, reviewLinks }
}
