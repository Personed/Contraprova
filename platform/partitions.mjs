import { hash, requireThat as check, token } from './common.mjs'
import { contractOf, matchesRule } from './evidence.mjs'
import { reportOf } from './projects.mjs'
import { expandCoverage, orderedRows } from '../lib/coverage.mjs'

const digest = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function executorOf(b) {
  if (b.states !== 1 || b.protocol !== 1 || b.coverage !== 1) return null
  const { adapter, runtime, repeat } = b.executor || {}
  check(
    digest(adapter) && digest(runtime) && Number.isInteger(repeat) && repeat >= 1 && repeat <= 5,
    'Informe o ambiente e as repetições do executor.',
  )
  return { adapter, runtime, repeat }
}

// Mesmo os contratos legados incluem a entrada, que não aparece na matriz.
function revisionOf(j, executor) {
  return hash(
    JSON.stringify([
      j.w,
      j.p,
      j.id,
      j.repoId,
      j.base,
      j.heads,
      j.spec,
      j.checks?.generation,
      j.request.map((r) => [r.id, contractOf(r)]),
      j.coverage,
      executor,
    ]),
  )
}

export function startPartition(j, executor) {
  j.partition = {
    revision: revisionOf(j, executor),
    executor,
    states: j.coverage.initial.map((mask) => ({ mask, attempts: 0 })),
  }
}

export function acceptsExecutor(j, executor) {
  return same(j.partition.executor, executor)
}

// A fila FIFO permanece com um marcador por trabalho. O próximo estado livre
// mantém o trabalho elegível. Sem vagas livres, acordar na primeira expiração.
export function updateProgress(j) {
  const { states } = j.partition
  const pending = states.filter((s) => !s.receipt)
  j.until = pending.length ? Math.min(...pending.map((s) => s.until ?? 0)) : 0
  j.progress = { completed: states.length - pending.length, total: states.length }
}

export function exhausted(j, at) {
  const expired = (s) => s.attempts >= 3 && (s.until ?? 0) <= at && !s.receipt
  return j.partition ? j.partition.states.some(expired) : j.attempts >= 3
}

export function reserveState(j, now, leaseMs) {
  const { states, revision, executor } = j.partition
  const slot = states.find((s) => !s.receipt && (s.until ?? 0) <= now)
  check(slot, 'Estado indisponível.', 409)
  const lease = token()
  slot.attempts++
  slot.lease = hash(lease)
  slot.until = now + leaseMs
  j.attempts = Math.max(j.attempts, slot.attempts)
  updateProgress(j)
  return {
    lease,
    revision,
    executor,
    mask: slot.mask,
    rules: slot.indices?.map((i) => j.request[i]) ?? j.request,
  }
}

export function reservedState(j, b) {
  const { states, revision, executor } = j.partition
  const slot = states.find((s) => s.mask === b.mask)
  check(
    slot &&
      !slot.receipt &&
      slot.until > Date.now() &&
      typeof b.lease === 'string' &&
      hash(b.lease) === slot.lease &&
      b.revision === revision &&
      revisionOf(j, executor) === revision,
    'Reserva expirada ou de outra revisão.',
    409,
  )
  return slot
}

export function addTiming(j, timing) {
  if (!timing || !j.timing) return
  for (const field of ['gitMs', 'probeMs', 'cacheHits', 'cacheMisses']) {
    const value = timing[field]
    if (Number.isSafeInteger(value) && value >= 0 && value <= 604800000)
      j.timing[field] = (j.timing[field] ?? 0) + value
  }
}

const omitted = (mask) => ({ mask, value: null, error: 'not_selected' })
function validatePiece(j, slot, rule, raw) {
  const { executor } = j.partition
  check(
    raw &&
      raw.ruleId === rule.id &&
      raw.contractId === contractOf(rule) &&
      matchesRule(raw, rule) &&
      raw.adapter === executor.adapter &&
      raw.repeat === executor.repeat &&
      same(raw.commits, [j.base, ...j.heads.map((h) => h.sha)]),
    'Resultado de outra revisão, contrato ou ambiente.',
    409,
  )
  check(
    Array.isArray(raw.parents) &&
      raw.parents.length === j.heads.length &&
      raw.parents.every(
        (v) => v === null || (typeof v === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v)),
      ),
    'Vínculos Git inválidos.',
    422,
  )
  const rows = raw.rows
  check(
    Array.isArray(rows) &&
      rows.length === 1 &&
      rows[0]?.mask === slot.mask &&
      rows[0].error !== 'not_selected',
    'Resultado fora do estado reservado.',
    422,
  )
  // A validação comum limita tamanho, normaliza perfis e descarta campos extras
  // antes de guardar qualquer fragmento. As lacunas são temporárias.
  const report = reportOf({
    ...raw,
    rows: j.coverage.universe.map((m) => (m === slot.mask ? rows[0] : omitted(m))),
  })
  return { ...report, adapter: raw.adapter, parents: raw.parents }
}

// Só após a primeira rodada inteira a expansão pode ser decidida. A ordem
// vem do plano e das regras originais, nunca da chegada dos executores.
function expand(j, reports) {
  const additional = new Map()
  for (const [index, report] of reports.entries()) {
    for (const mask of expandCoverage(j.coverage, report)) {
      if (!additional.has(mask)) additional.set(mask, { mask, indices: [], attempts: 0 })
      additional.get(mask).indices.push(index)
    }
  }
  j.partition.states.push(...additional.values())
}

export async function collectState(db, j, slot, b, receipt) {
  const rules = slot.indices?.map((i) => j.request[i]) ?? j.request
  check(Array.isArray(b.reports) && b.reports.length === rules.length, 'Faltam resultados do estado.', 422)
  const reports = (await db.get('fragments', j.p, j.id)) ?? []
  for (const [k, rule] of rules.entries()) {
    const index = slot.indices?.[k] ?? k
    const report = validatePiece(j, slot, rule, b.reports[k])
    if (reports.length)
      check(
        same(reports[0].parents, report.parents) && same(reports[0].branches, report.branches),
        'Identidade Git incompatível entre estados.',
        409,
      )
    if (!reports[index]) reports[index] = report
    else reports[index].rows[slot.mask] = report.rows[slot.mask]
  }
  addTiming(j, b.timing)
  slot.receipt = receipt
  delete slot.lease
  delete slot.until
  const { states } = j.partition
  if (states.length === j.coverage.initial.length && states.every((s) => s.receipt)) expand(j, reports)
  updateProgress(j)
  if (states.some((s) => !s.receipt)) {
    await db.put('fragments', j.p, j.id, reports)
    await db.put('job', j.p, j.id, j)
    return null
  }
  j.stateReceipts = [...(j.stateReceipts ?? []), ...states.map((s) => s.receipt)]
  for (const report of reports) report.rows = orderedRows(j.coverage, report)
  return reports
}
