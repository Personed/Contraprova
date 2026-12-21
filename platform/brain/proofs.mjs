import { id, integer, line, object, requireThat as check } from '../common.mjs'
import { contractOf, matchesRule } from '../evidence.mjs'

const fields = ['ruleId', 'ruleRevision', 'runId', 'runRevision', 'caseId', 'caseRevision']
const incompatible = 'Referência de prova ausente, desatualizada ou incompatível.'

// O ID da regra identifica a versão. O contrato verifica o conteúdo efetivamente medido.
// started e sequence são as revisões lógicas do executor e do caso, não relógios do cliente.
export async function attach(ctx, proof, decisionId, checkpointId = null) {
  const { db, projectId, agent, one } = ctx
  object(proof, 1000)
  check(
    Object.keys(proof).every((field) => fields.includes(field)),
    'Campo de prova inválido.',
  )
  const { ruleId, ruleRevision, runId, runRevision, caseId, caseRevision } = proof
  check(
    line(ruleId, 24) === ruleId && line(runId, 24) === runId && /^[a-f0-9]{64}$/.test(line(ruleRevision, 64)),
    'Referência inválida.',
  )
  integer(runRevision, 1, Number.MAX_SAFE_INTEGER)
  const rule = await db.get('rule', projectId, ruleId)
  const run = await db.get('run', projectId, runId)
  check(
    rule?.id === ruleId &&
      rule.status === 'approved' &&
      contractOf(rule) === ruleRevision &&
      run?.id === runId &&
      run.scope?.project === projectId &&
      run.ruleId === ruleId &&
      run.scope.contract === ruleRevision &&
      (!rule.contract || matchesRule(run.report, rule)) &&
      run.started === runRevision &&
      run.summary?.status,
    incompatible,
    409,
  )
  if (caseId !== undefined || caseRevision !== undefined) {
    check(line(caseId, 24) === caseId, 'Referência de caso inválida.')
    integer(caseRevision, 1, Number.MAX_SAFE_INTEGER)
    const issue = await db.get('finding', projectId, caseId)
    const occurrence = await db.get('occurrence', projectId, runId)
    const failure =
      occurrence?.id === runId &&
      occurrence.issueId === caseId &&
      occurrence.ruleId === ruleId &&
      occurrence.scope?.project === projectId
    const resolution =
      issue?.status === 'resolved' &&
      issue.resolvedBy === runId &&
      issue.resolution?.runId === runId &&
      issue.resolution.sequence === caseRevision
    check(
      issue?.id === caseId &&
        issue.scope?.project === projectId &&
        issue.sequence === caseRevision &&
        ((failure && (issue.protectedBy || issue.ruleId) === ruleId) ||
          (resolution && (issue.resolution.ruleId || issue.protectedBy || issue.ruleId) === ruleId)),
      incompatible,
      409,
    )
  }
  const link = await one(
    `INSERT INTO brain_proofs (workspace_id,project_id,id,author,decision_id,checkpoint_id,
      run_id,run_revision,rule_id,rule_revision,case_id,case_revision)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT DO NOTHING RETURNING id`,
    [
      id(),
      agent,
      decisionId,
      checkpointId,
      runId,
      runRevision,
      ruleId,
      ruleRevision,
      caseId ?? null,
      caseRevision ?? null,
    ],
  )
  check(link, 'Prova já vinculada.', 409)
  return link.id
}

export function linkProof(ctx, input) {
  return ctx.command('linkProof', input, ['decisionId', 'revision', 'proof'], async (data) => {
    const decision = await ctx.one(
      'SELECT id, revision FROM brain_decisions WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND revision=$4',
      [line(data.decisionId, 24), integer(data.revision, 1, 2147483647)],
    )
    check(decision, incompatible, 409)
    return {
      id: await attach(ctx, data.proof, decision.id),
      decisionId: decision.id,
      revision: decision.revision,
    }
  })
}
