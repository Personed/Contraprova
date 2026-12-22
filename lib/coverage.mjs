import { analyze, size, sortedMasks } from './matrix.mjs'
import { matches } from './measurement.mjs'
import { profileMetric, usesProfile } from './profiles.mjs'

// O teto é por regra. Oito estados comportam a matriz completa de três mudanças
// e, para cinco, a base, os cinco isolados, a combinação final e um grupo.
export function coveragePolicy(input = {}) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !['mode', 'limit', 'seed'].includes(key))
  )
    throw Error('Política de cobertura inválida.')
  const { mode = 'exhaustive', limit = 32, seed = 0 } = input
  if (!['exhaustive', 'pairs', 'triples'].includes(mode)) throw Error('Modo de cobertura inválido.')
  if (!Number.isInteger(limit) || limit < 8 || limit > 32 || (mode === 'exhaustive' && limit !== 32))
    throw Error('Use de 8 a 32 estados por regra. A matriz exaustiva exige teto de 32.')
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw Error('Use uma semente inteira de 0 a 4294967295.')
  return { mode, limit, seed }
}

// Desempate estável por máscara, independente da ordem de leitura das linhas.
function tie(mask, seed) {
  let x = (seed + Math.imul(mask, 0x9e3779b9)) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b)
  return (x ^ (x >>> 16)) >>> 0
}

function byRisk(seed, signals) {
  // Os sinais da #46 descrevem uma relação com o alvo (bit A).
  const score = (mask) => {
    const totals = [0, 0, 0, 0, 0, 0]
    if (mask & 1 && signals.length) {
      totals[0] = 1
      for (const [index, candidate] of signals.entries()) {
        if (!(mask & (1 << (index + 1))) || !candidate) continue
        totals[1] += Number(candidate.decision === 'pinned')
        totals[2] += candidate.contracts || 0
        totals[3] += candidate.resources || 0
        totals[4] += candidate.history || 0
        totals[5] += candidate.files || 0
      }
    }
    return totals
  }
  return (a, b) => {
    const left = score(a),
      right = score(b)
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return right[i] - left[i]
    return tie(a, seed) - tie(b, seed) || a - b
  }
}

// Ordenar apenas as máscaras, sem transmitir os sinais do GitHub ao executor.
// Entre vizinhos, investigar primeiro os subconjuntos que podem provar um mínimo.
function remainingMasks(universe, initial, priority) {
  const selected = new Set(initial)
  return universe.filter((m) => !selected.has(m)).sort((a, b) => size(a) - size(b) || priority(a, b))
}

export function planCoverage(n, policy, rules = 1, signals = []) {
  if (!Number.isInteger(n) || n < 1 || n > 5) throw Error('Use de uma a cinco mudanças.')
  const normalized = coveragePolicy(policy)
  // Ao promover uma amostra pequena, use a política exaustiva completa.
  // O teto amostral deixaria o plano incompatível com a validação no executor.
  const { mode, limit, seed } = n <= 3 ? coveragePolicy() : normalized
  const universe = Array.from({ length: 2 ** n }, (_, i) => i)
  const priority = byRisk(seed, signals)
  const groups = (k) => universe.filter((m) => size(m) === k).sort(priority)
  const initial =
    mode === 'exhaustive'
      ? sortedMasks(n)
      : [
          0,
          ...universe.filter((m) => size(m) === 1),
          universe.length - 1,
          ...(mode === 'triples' ? groups(3) : []),
          ...groups(2),
        ].slice(0, limit)
  const maximum = Math.min(universe.length, limit) * rules
  // Só há disputa se a primeira rodada deixou vagas, mas o teto não cobre tudo.
  const ranked = signals.length > 0 && initial.length < limit && limit < universe.length
  return {
    mode,
    limit,
    seed,
    universe,
    initial,
    ...(ranked && { expansionOrder: remainingMasks(universe, initial, priority) }),
    estimate: {
      rules,
      initial: initial.length * rules,
      maximum,
      exhaustive: universe.length * rules,
      maxProbes: maximum * 5,
    },
  }
}

// O servidor ordena os grupos pelo risco. Antes de preparar árvores locais,
// conferir o universo e os tamanhos permitidos sem depender desses sinais.
export function validatePlan(plan, n, rules) {
  const { mode, limit, seed, initial, expansionOrder } = plan
  const expected = planCoverage(n, { mode, limit, seed }, rules)
  const valid = (masks, pattern) =>
    Array.isArray(masks) &&
    masks.length === pattern.length &&
    new Set(masks).size === masks.length &&
    pattern.every((m, i) => expected.universe.includes(masks[i]) && size(masks[i]) === size(m))
  if (mode !== expected.mode || !valid(initial, expected.initial))
    throw Error('Estados incompatíveis com o plano de cobertura.')
  if (expansionOrder !== undefined) {
    const rest = sortedMasks(n).filter((m) => !initial.includes(m))
    if (
      initial.length >= limit ||
      limit >= expected.universe.length ||
      !valid(expansionOrder, rest) ||
      expansionOrder.some((m) => initial.includes(m))
    )
      throw Error('Estados incompatíveis com o plano de cobertura.')
    expected.expansionOrder = expansionOrder
  }
  return { ...expected, initial }
}

// Uma rodada de expansão por regra. O servidor reproduz a decisão a partir
// das linhas iniciais. Erros ou medições instáveis não simulam divergências.
export function expandCoverage(plan, report) {
  const remaining = plan.limit - plan.initial.length
  if (!remaining || plan.initial.length === plan.universe.length) return []
  const initial = new Set(plan.initial)
  const failed = report.rows.filter(({ mask, value }) => {
    if (!initial.has(mask) || !mask || value === null) return false
    if (usesProfile(report.contract)) {
      const metric = profileMetric(value, report)
      return !metric.reason && !metric.passed
    }
    return !matches(value, report)
  })
  if (!failed.length) return []
  // Reservas anteriores e ensaios manuais conservam o desempate pela semente.
  const order = plan.expansionOrder ?? remainingMasks(plan.universe, initial, byRisk(plan.seed, []))
  return order.filter((mask) => failed.some((row) => size(mask ^ row.mask) === 1)).slice(0, remaining)
}

// A ordem de preparação de árvores pode variar conforme o paralelismo e o
// compartilhamento entre regras. Publicar na ordem definida para cada regra.
export function orderedRows(plan, report, expanded = expandCoverage(plan, report)) {
  const rows = new Map(report.rows.map((row) => [row.mask, row]))
  const masks = new Set([...plan.initial, ...expanded, ...plan.universe])
  return Array.from(masks, (mask) => rows.get(mask))
}

export function coverageResult(plan, report, summary = analyze(report)) {
  const universe = plan?.universe ?? Array.from({ length: summary.count }, (_, i) => i)
  const attempted = report.rows
    .filter((r) => r.error !== 'not_selected')
    .map((r) => r.mask)
    .sort((a, b) => a - b)
  const expanded = plan ? expandCoverage(plan, report) : []
  if (plan) {
    const required = new Set([...plan.initial, ...expanded])
    if (attempted.length !== required.size || attempted.some((m) => !required.has(m)))
      throw Error('Estados incompatíveis com o plano de cobertura.')
  }
  const missing = new Set(summary.unknown)
  const measured = universe.filter((m) => !missing.has(m))
  const gaps = universe.filter((m) => missing.has(m))
  return {
    ...(plan ?? { mode: 'import', universe }),
    expanded,
    attempted,
    measured,
    gaps,
    exhausted: Boolean(plan && attempted.length === plan.limit && attempted.length < universe.length),
    requiresRerun: gaps.length > 0,
  }
}

// Controle e correção repetem o mínimo na mesma ordem. A terceira rodada é sempre exaustiva.
export function verificationGroups({ heads, minimum, target, rules, ruleId, commit }) {
  const rule = rules.find((r) => r.id === ruleId)
  if (!rule || !heads[target] || !(minimum & (1 << target)) || minimum >= 1 << heads.length)
    throw Error('Participante fora do caso mínimo.')
  const fixed = heads.map((h, i) => (i === target ? { ...h, sha: commit } : h))
  const selected = (list) => list.filter((_, i) => minimum & (1 << i))
  return [
    { heads: selected(heads), rules: [rule] },
    { heads: selected(fixed), rules: [rule] },
    { heads: fixed, rules },
  ]
}
