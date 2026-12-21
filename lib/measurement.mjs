import { qualityProfile, qualityReasons, validateQualityPolicy, normalizeQuality, qualityStats } from './quality.mjs'
import { validateEventPolicy, normalizeTrace, eventDifference, traceKey } from './events.mjs'
// Contrato compartilhado pelo executor, servidor, painel e laboratório offline.
export const STRUCTURED = 'counter/2'
const legacyErrors = ['probe', 'merge', 'unstable']
const adapterErrors = ['probe', 'timeout', 'missing_value', 'output_limit', 'invalid_output']
const errors = [...legacyErrors, ...adapterErrors, 'unsupported_version', 'contract_mismatch']
export const validError = (error, contract) =>
  (contract ? errors : legacyErrors).includes(error) ||
  (qualityProfile(contract?.type) && typeof error === 'string' && Object.hasOwn(qualityReasons, error))
const recordValue = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const bytes = (s) => new TextEncoder().encode(s).length
const allowed = (v, fields) => recordValue(v) && Object.keys(v).every((k) => fields.includes(k))

function demand(condition, code = 'invalid_output') {
  if (!condition) throw Object.assign(new TypeError(code), { code })
}

// Ordenar as chaves inclusive em objetos aninhados, sem atribuir propriedades recebidas.
export function canonical(value, depth = 0) {
  demand(depth <= 16)
  if (Array.isArray(value)) return '[' + value.map((v) => canonical(v, depth + 1)).join(',') + ']'
  if (recordValue(value))
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(value[k], depth + 1))
        .join(',') +
      '}'
    )
  demand(
    value === null ||
      typeof value === 'boolean' ||
      typeof value === 'string' ||
      (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER),
  )
  return JSON.stringify(value)
}

export function revisionContent({ name, input, unit, expected, contract }) {
  // Manter inclusive a ordem de inserção no hash histórico.
  return contract === undefined
    ? JSON.stringify([name, input, unit, expected])
    : canonical([STRUCTURED, name, input, unit, expected, contract], -1)
}

function atPath(value, path) {
  for (const part of path.slice(1).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
    demand(
      (recordValue(value) || (Array.isArray(value) && /^(0|[1-9]\d*)$/.test(key))) &&
        Object.hasOwn(value, key),
      'missing_value',
    )
    value = value[key]
  }
  demand(value != null, 'missing_value')
  return value
}

export function validateContract(contract, expected) {
  demand(allowed(contract, ['version', 'type', 'paths']) && contract.version === 2, 'unsupported_version')
  demand(['integer', 'boolean', 'json', 'events'].includes(contract.type) || qualityProfile(contract.type))
  demand(bytes(canonical(contract)) <= 4096, 'output_limit')
  if (qualityProfile(contract.type)) {
    demand(contract.paths === undefined)
    validateQualityPolicy(contract.type, expected)
    demand(bytes(canonical(expected)) <= 2048, 'output_limit')
    return
  }
  if (contract.type === 'events') {
    demand(contract.paths === undefined)
    validateEventPolicy(expected)
    demand(bytes(canonical(expected)) <= 2048, 'output_limit')
    return
  }
  const paths = contract.paths
  if (paths !== undefined) {
    demand(contract.type === 'json' && Array.isArray(paths) && paths.length >= 1 && paths.length <= 16)
    const seen = new Set()
    for (const entry of paths) {
      demand(allowed(entry, ['path', 'tolerance']))
      const { path, tolerance } = entry
      demand(
        typeof path === 'string' &&
          path.startsWith('/') &&
          bytes(path) <= 128 &&
          !/~(?![01])/.test(path) &&
          !seen.has(path),
      )
      seen.add(path)
      if (tolerance !== undefined)
        demand(Number.isFinite(tolerance) && tolerance >= 0 && tolerance <= Number.MAX_SAFE_INTEGER)
    }
  }
  validateValue(expected, contract)
}

export function validateValue(value, contract, expected, repeat = 1) {
  demand(value != null, 'missing_value')
  if (contract.type === 'integer' || contract.type === 'boolean') {
    demand(contract.type === 'integer' ? Number.isSafeInteger(value) : typeof value === 'boolean')
    return value
  }
  if (qualityProfile(contract.type)) value = normalizeQuality(value, contract.type, expected, repeat)
  if (contract.type === 'events') value = normalizeTrace(value, expected)
  demand(recordValue(value) || Array.isArray(value))
  demand(bytes(canonical(value)) <= 1024, 'output_limit')
  for (const { path, tolerance } of contract.paths ?? []) {
    const selected = atPath(value, path)
    if (tolerance !== undefined) demand(typeof selected === 'number')
  }
  return value
}

export function repetitionKey(value, report) {
  return canonical(report.contract?.type === 'events' ? traceKey(value, report.expected) : value)
}

// Comparar os decimais representados no JSON, inclusive no limite (1,1 - 1 = 0,1).
function within(value, expected, tolerance) {
  const parts = [value, expected, tolerance].map((x) => {
    const [digits, exponent = 0] = String(x).split('e')
    return [BigInt(digits.replace('.', '')), Number(exponent) - (digits.split('.')[1]?.length ?? 0)]
  })
  const base = Math.min(...parts.map(([, exp]) => exp))
  const [v, e, limit] = parts.map(([digits, exp]) => digits * 10n ** BigInt(exp - base))
  return (v >= e ? v - e : e - v) <= limit
}

export function matches(value, { expected, contract, repeat }) {
  if (value == null) return false
  if (qualityProfile(contract?.type) || contract?.type === 'events') {
    try {
      validateContract(contract, expected)
      // A comparação de uma correção recebe a regra e as séries já validadas, sem o cabeçalho da matriz.
      const count = repeat ?? (contract.type === 'latency' ? value.series?.length : 1)
      demand(Number.isInteger(count) && count >= 1 && count <= 5)
      const checked = validateValue(value, contract, expected, count)
      return contract.type === 'events'
        ? eventDifference(checked, expected) === null
        : qualityStats(checked, { contract, expected }).passed
    } catch {
      return false
    }
  }
  if (!contract?.paths)
    return contract?.type === 'json' ? canonical(value) === canonical(expected) : value === expected
  return contract.paths.every(({ path, tolerance }) => {
    const v = atPath(value, path),
      e = atPath(expected, path)
    return tolerance === undefined ? canonical(v) === canonical(e) : within(v, e, tolerance)
  })
}

export function readMeasurement(output, report) {
  if (!report.contract) {
    if (!/^-?[0-9]+$/.test(output) || !Number.isSafeInteger(Number(output)))
      throw Error('O teste precisa imprimir só um inteiro.')
    return Number(output)
  }
  demand(typeof output === 'string' && bytes(output) <= 4096, 'output_limit')
  let data
  try {
    data = JSON.parse(output)
  } catch {
    demand(false)
  }
  demand(allowed(data, ['version', 'ruleRevision', 'value', 'error']))
  demand(data.version === 2, 'unsupported_version')
  demand(data.ruleRevision === report.ruleRevision, 'contract_mismatch')
  if (Object.hasOwn(data, 'error')) {
    const qualityError = qualityProfile(report.contract.type) &&
      typeof data.error === 'string' && Object.hasOwn(qualityReasons, data.error)
    demand(!Object.hasOwn(data, 'value') && (adapterErrors.includes(data.error) || qualityError))
    demand(false, data.error)
  }
  const value = validateValue(data.value, report.contract, report.expected)
  return JSON.parse(canonical(value))
}
