import { integer, requireThat as check } from '../common.mjs'
import { checkedReading, historicalEvidence } from '../evidence.mjs'
import { impactAt, ruleBinding } from '../impact.mjs'
import { isSha, supported, traceImpact } from '../../lib/impact.mjs'

function reference(p, run) {
  return {
    runId: run.id,
    runRevision: run.started,
    source: run.source,
    ...(run.source === 'worker' &&
      run.scope.participants.length === 1 && { commit: run.scope.participants[0].sha }),
    reviewPath: '/#execucoes/' + p.id + '/' + run.id,
  }
}

// Uma decisão continua sendo uma declaração do autor. Somente a medição é verificável.
function decisions(links, runs) {
  const unique = new Map()
  for (const { decisionId, revision, text, proofId, runId, runRevision } of links) {
    if (
      unique.has(decisionId) ||
      !runs.some((run) => run?.id === runId && run.started === Number(runRevision))
    )
      continue
    unique.set(decisionId, { kind: 'hypothesis', decisionId, revision, text, proofId, runId })
  }
  return [...unique.values()]
}

// Uma decisão também pode documentar uma execução aprovada sem nenhum caso aberto.
async function decisionEvidence(db, p, rule, binding) {
  const links = await db.reviewLinks(p, rule.id, binding.ruleRevision)
  if (!links.length) return
  const run = await db.get('run', p.id, links[0].runId)
  if (!(await checkedReading(db, p, run, rule, 'passed'))) return
  const notes = decisions(links, [run])
  if (notes.length)
    return {
      status: 'passed',
      observedAt: run.at,
      validUntil: null,
      proof: reference(p, run),
      decisions: notes,
    }
}

async function evidenceFor(db, p, rule, binding) {
  const issue = await db.latestCase(p.id, rule.id)
  if (!issue) return rule.incident ? undefined : decisionEvidence(db, p, rule, binding)
  const evidence = await historicalEvidence(db, p, issue, rule)
  if (!evidence) return
  const { failure, proof } = evidence
  const incident = issue.incident
  const links = await db.reviewLinks(p, rule.id, binding.ruleRevision, issue)
  return {
    status: issue.status,
    caseId: issue.id,
    caseRevision: issue.sequence,
    observedAt: issue.last,
    validUntil: incident?.expiresAt ?? null,
    failure: reference(p, failure),
    ...(proof && { proof: reference(p, proof) }),
    ...(incident && {
      cause: incident.cause,
      incident: {
        id: incident.id,
        sourceId: incident.sourceId,
        revision: incident.revision,
        provider: incident.provider,
        base: issue.scope.base,
        broken: incident.broken,
        fixed: issue.resolution?.incident?.fixed ?? null,
      },
    }),
    decisions: decisions(links, [failure, proof]),
  }
}

// Um incidente sem teste vinculado só acompanha o arquivo enquanto o blob medido
// existir no mesmo caminho. A coincidência de nome, sozinha, não é uma fonte.
async function changedCommit(snapshotFor, source, incident) {
  for (const [sha, base] of [
    [incident.fixed, incident.broken],
    [incident.broken, incident.base],
  ]) {
    if (!sha) continue
    const snapshot = await snapshotFor(sha)
    if (!snapshot?.files.some((f) => f.path === source.path && f.blob === source.blob)) continue
    const before = await snapshotFor(base)
    if (before && before.files.find((f) => f.path === source.path)?.blob !== source.blob) return sha
  }
}

async function compatibleTest(snapshotFor, snapshot, test, evidence) {
  const current = snapshot.files.find((f) => f.path === test)
  if (!current) return false
  for (const run of [evidence.failure, evidence.proof]) {
    if (!run?.commit) continue
    const recorded = await snapshotFor(run.commit)
    if (recorded && recorded.files.find((f) => f.path === test)?.blob !== current.blob) return false
  }
  return true
}

function rank(item) {
  if (item.kind === 'fact') return item.evidence.status === 'open' ? 0 : 1
  if (item.source.uncertain) return 4
  return item.evidence ? 2 : 3
}

export async function reviewMemory(db, p, query) {
  check(
    query &&
      typeof query === 'object' &&
      !Array.isArray(query) &&
      Object.keys(query).every((k) => ['sha', 'file', 'limit', 'history'].includes(k)),
    'Consulta de memória inválida.',
  )
  const { sha, file, limit = 5, history = true } = query
  check(
    isSha(sha) && supported(file) && typeof history === 'boolean',
    'Informe uma revisão e um arquivo válidos.',
  )
  integer(limit, 1, 25)
  // Projetos restaurados com um mesmo ID em espaços diferentes têm dados legados ambíguos.
  const project = await db.tokenProject({ w: p.w, p: p.id })
  check(project?.w === p.w && project.id === p.id, 'Projeto não encontrado.', 404)
  const snapshots = new Map()
  const snapshotFor = async (id) => {
    if (!snapshots.has(id)) snapshots.set(id, await impactAt(db, p, id))
    return snapshots.get(id)
  }
  const snapshot = await snapshotFor(sha)
  const origin = snapshot?.files.find((f) => f.path === file)
  check(origin, 'Arquivo fora desta revisão.', 404)
  const rules = (await db.list('rule', p.id, 500)).filter((r) => r.status === 'approved')
  const bindings = rules.map(ruleBinding)
  const paths = new Map()
  for (const path of traceImpact(snapshot, file, bindings)) {
    const end = path.steps.at(-1)
    if (end.kind === 'rule') paths.set(end.ruleId, path)
  }
  const items = []
  for (const [i, rule] of rules.entries()) {
    const path = paths.get(rule.id)
    if (!path && !(history && rule.incident)) continue
    const binding = bindings[i]
    let evidence = history ? await evidenceFor(db, p, rule, binding) : undefined
    if (evidence && binding.test && !(await compatibleTest(snapshotFor, snapshot, binding.test, evidence)))
      evidence = undefined
    const commit = evidence?.incident && (await changedCommit(snapshotFor, origin, evidence.incident))
    if (!path && !commit) continue
    const source = {
      sha,
      file,
      blob: origin.blob,
      ...(commit
        ? { commit, relation: 'changed', uncertain: false }
        : {
            relation: path.steps.at(-1).relation,
            uncertain: path.uncertain,
            steps: path.steps.map(({ relation, at, line }) => ({ relation, at, line })),
          }),
    }
    const fact =
      evidence &&
      !source.uncertain &&
      (!evidence.failure || evidence.failure.source === 'worker') &&
      (!evidence.proof || evidence.proof.source === 'worker')
    items.push({
      kind: fact ? 'fact' : 'hypothesis',
      ruleId: rule.id,
      name: rule.name,
      ruleRevision: binding.ruleRevision,
      source,
      ...(evidence && { evidence }),
    })
  }
  items.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.evidence?.caseRevision ?? 0) - (a.evidence?.caseRevision ?? 0) ||
      (a.source.steps?.length ?? 0) - (b.source.steps?.length ?? 0) ||
      a.name.localeCompare(b.name, 'pt-BR') ||
      a.ruleId.localeCompare(b.ruleId),
  )
  return {
    format: 'counter/review-memory/1',
    history,
    items: items.slice(0, limit),
    truncated: items.length > limit,
  }
}
