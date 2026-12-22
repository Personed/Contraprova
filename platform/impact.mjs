import {
  destinations,
  fileKind,
  isSha,
  legacyFormat,
  materialize,
  maxDepth,
  supported,
  traceImpact,
} from '../lib/impact.mjs'
import { contractOf } from './evidence.mjs'
import { integer, log, now, requireThat as check } from './common.mjs'

const scope = (p) => p.w + '/' + p.id
export const impactAt = (db, p, sha) => db.get('impact', scope(p), sha)

export async function saveImpact(db, p, actor, index) {
  const key = scope(p)
  check(
    isSha(index?.sha) && (index.base === null || isSha(index.base)),
    'Informe o SHA completo do índice.',
    422,
  )
  const previous = index.base ? await db.get('impact', key, index.base) : null
  check(
    !index.base || previous,
    'Importe a revisão base neste projeto antes da atualização incremental.',
    409,
  )
  let snapshot
  try {
    snapshot = materialize(index, previous)
  } catch (error) {
    check(false, error.message, 422)
  }
  const old = await db.get('impact', key, index.sha)
  if (old) {
    check(
      (old.format ?? legacyFormat) === snapshot.format,
      'Este SHA já usa outra versão do coletor. Importe um índice completo do próximo SHA.',
      409,
    )
    check(
      JSON.stringify(old.files) === JSON.stringify(snapshot.files),
      'Este SHA já tem outro índice. Confira a origem.',
      409,
    )
    return { sha: index.sha, reused: true }
  }
  const changed = index.base ? index.files.map((f) => f.path).sort() : []
  const removed = index.removed.toSorted()
  const revision = {
    sha: index.sha,
    format: snapshot.format,
    base: index.base,
    count: snapshot.files.length,
    changed: changed.length,
    removed: removed.length,
    at: now(),
  }
  await db.put('impact', key, index.sha, { ...snapshot, changed, removed, revision })
  await db.put('impactRevision', key, index.sha, revision)
  await log(db, p.w, actor, 'Indexou impacto', index.sha)
  return { sha: index.sha, reused: false }
}

// As regras seguem a aprovação atual do projeto. Não persistir vínculos que possam ser revogados.
export async function bindings(db, p) {
  return (await db.list('rule', p.id, 500)).filter((r) => r.status === 'approved').map(ruleBinding)
}

export function ruleBinding(r) {
  return {
    id: r.id,
    name: r.name,
    ruleRevision: contractOf(r),
    test: r.discovery?.test ?? r.input?.test,
    events: r.contract?.type === 'events' ? r.expected.steps.map((s) => s.name) : [],
  }
}

export async function readImpact(db, p, query, { includeFiles = false } = {}) {
  check(
    query &&
      typeof query === 'object' &&
      !Array.isArray(query) &&
      Object.keys(query).every((k) => ['sha', 'file', 'kind', 'offset', 'limit'].includes(k)),
    'Parâmetros de impacto inválidos.',
  )
  const { file, sha, kind, offset = 0, limit = 12 } = query
  check(kind === undefined || destinations.includes(kind), 'Tipo de destino inválido.')
  check(sha === undefined || isSha(sha), 'Use o SHA completo do commit.')
  check(file === undefined || supported(file), 'Caminho de arquivo inválido.')
  integer(offset, 0, 10000)
  integer(limit, 1, 25)
  const key = scope(p)
  const revisions = await db.list('impactRevision', key, 20)
  if (!sha && !revisions.length) return { revisions, paths: [], total: 0 }
  const snapshot = await impactAt(db, p, sha || revisions[0].sha)
  check(snapshot, 'Revisão não indexada neste projeto.', 404)
  const { revision, changed, removed } = snapshot
  const start = file ?? changed[0] ?? snapshot.files[0]?.path
  const source = snapshot.files.find((f) => f.path === start)
  check(!start || source, 'Arquivo fora desta revisão.', 404)
  const all = start ? traceImpact(snapshot, start, await bindings(db, p)) : []
  const groups = Object.groupBy(all, (path) => path.steps.at(-1).kind)
  const counts = Object.fromEntries(Object.entries(groups).map(([key, items]) => [key, items.length]))
  const paths = kind ? groups[kind] || [] : all
  return {
    revision,
    revisions,
    file: start ?? null,
    sourceKind: source ? fileKind(start, source.facts) : null,
    counts,
    ...(includeFiles && { files: snapshot.files.map((f) => f.path), changed, removed }),
    origin: 'declared',
    maxDepth,
    offset,
    limit,
    total: paths.length,
    truncated: offset + limit < paths.length,
    paths: paths.slice(offset, offset + limit),
  }
}
