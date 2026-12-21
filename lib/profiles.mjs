// Perfis de counter/2. Somente dados sintéticos e operações determinísticas,
// compartilhadas pelo executor, pela API e pela análise offline.
export const profileTypes = ['performance', 'visual']
export const usesProfile = (contract) => profileTypes.includes(contract?.type)

function requireProfile(ok, code = 'invalid_output') {
  if (!ok) throw Object.assign(new TypeError(code), { code })
}
const exactKeys = (v, keys) =>
  v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === keys.length &&
  keys.every((k) => Object.hasOwn(v, k))
const inRange = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max
const platformLabel = (s) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/.test(s)
const micros = (v) => Math.round(v * 1000)
const duration = (v) => Number.isFinite(v) && v > 0 && v <= 300000 && micros(v) / 1000 === v
const sameEnvironment = (a, b) => Object.keys(a).every((k) => a[k] === b[k])

function checkEnvironment(type, env) {
  requireProfile(platformLabel(env?.platform))
  if (type === 'performance') {
    requireProfile(
      exactKeys(env, ['platform', 'runtime', 'machine']) &&
        platformLabel(env.runtime) &&
        platformLabel(env.machine),
    )
  } else {
    requireProfile(exactKeys(env, ['platform', 'browser', 'scale', 'fonts']))
    requireProfile(platformLabel(env.browser) && /-\d+(\.\d+){2,3}$/.test(env.browser))
    requireProfile(Number.isFinite(env.scale) && env.scale >= 0.5 && env.scale <= 4)
    requireProfile(typeof env.fonts === 'string' && /^[a-f0-9]{64}$/.test(env.fonts))
  }
}

function masked(policy, i) {
  const x = i % policy.width,
    y = Math.floor(i / policy.width)
  return policy.masks.some((m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height)
}

// Cada trio codifica um pixel RGB444. Os trechos mascarados ficam no executor.
function cleanPixels(pixels, policy) {
  const n = policy.width * policy.height
  requireProfile(typeof pixels === 'string' && pixels.length === n * 3 && /^[0-9a-f]+$/.test(pixels))
  let clean = '',
    compared = 0
  for (let i = 0; i < n; i++) {
    if (masked(policy, i)) clean += '000'
    else {
      clean += pixels.slice(3 * i, 3 * i + 3)
      compared++
    }
  }
  return { clean, compared }
}

export function validateProfilePolicy(type, p) {
  checkEnvironment(type, p?.environment)
  if (type === 'performance') {
    requireProfile(
      exactKeys(p, ['environment', 'warmup', 'minSamples', 'percentile', 'budgetMs', 'maxSpreadPct']),
    )
    requireProfile(inRange(p.warmup, 0, 32) && inRange(p.minSamples, 5, 128 - p.warmup))
    requireProfile(
      [50, 95, 99].includes(p.percentile) && duration(p.budgetMs) && inRange(p.maxSpreadPct, 0, 100),
    )
    return
  }
  requireProfile(
    exactKeys(p, [
      'environment',
      'width',
      'height',
      'masks',
      'reference',
      'threshold',
      'maxChanged',
      'minSamples',
    ]),
  )
  requireProfile(inRange(p.width, 1, 256) && inRange(p.height, 1, 256) && p.width * p.height <= 256)
  requireProfile(inRange(p.threshold, 0, 14) && inRange(p.minSamples, 2, 5))
  requireProfile(Array.isArray(p.masks) && p.masks.length <= 16)
  for (const m of p.masks) {
    requireProfile(exactKeys(m, ['x', 'y', 'width', 'height']))
    requireProfile(inRange(m.x, 0, p.width - 1) && inRange(m.y, 0, p.height - 1))
    requireProfile(inRange(m.width, 1, p.width - m.x) && inRange(m.height, 1, p.height - m.y))
  }
  // A referência faz parte da revisão imutável. Recusar pixels privados antes de gravar a regra.
  const { clean, compared } = cleanPixels(p.reference, p)
  requireProfile(p.reference === clean && inRange(p.maxChanged, 0, compared - 1))
}

export function normalizeProfile(value, type, policy, repeat) {
  checkEnvironment(type, value?.environment)
  const series = type === 'performance' ? value.runs : value.durationsMs
  requireProfile(
    Array.isArray(series) &&
      inRange(series.length, 1, 5) &&
      (repeat === undefined || series.length === repeat),
  )
  if (type === 'performance') {
    requireProfile(exactKeys(value, ['environment', 'runs']))
    for (const run of series) requireProfile(Array.isArray(run) && run.length <= 128 && run.every(duration))
    return value
  }
  requireProfile(exactKeys(value, ['environment', 'pixels', 'durationsMs']) && series.every(duration))
  return { ...value, pixels: cleanPixels(value.pixels, policy).clean }
}

// Uma invocação produz uma série ou um quadro. Só o executor reúne repetições.
// Duas imagens com a mesma contagem, mas em posições diferentes, não são estáveis.
export function combineProfile(values, type) {
  const { environment, pixels } = values[0]
  requireProfile(
    values.every((v) => sameEnvironment(environment, v.environment)),
    'environment_mismatch',
  )
  if (type === 'performance') return { environment, runs: values.map((v) => v.runs[0]) }
  requireProfile(
    values.every((v) => v.pixels === pixels),
    'unstable',
  )
  return { environment, pixels, durationsMs: values.map((v) => v.durationsMs[0]) }
}

const rank = (sorted, p) => sorted[Math.ceil((sorted.length * p) / 100) - 1]
const totalMs = (times) => times.reduce((sum, t) => sum + micros(t), 0) / 1000
function latencyMetrics({ runs }, p) {
  const series = runs.map((r) =>
    r
      .slice(p.warmup)
      .map(micros)
      .sort((a, b) => a - b),
  )
  const pooled = series.flat().sort((a, b) => a - b)
  const stats = { samples: pooled.length, costMs: totalMs(runs.flat()) }
  if (series.some((r) => r.length < p.minSamples)) return { ...stats, reason: 'insufficient_samples' }
  // Pior percentil por repetição. Uma série longa nunca dilui uma curta.
  for (const percent of [50, 95, 99])
    stats['p' + percent] = Math.max(...series.map((r) => rank(r, percent))) / 1000
  const value = stats['p' + p.percentile]
  const over = series.map((r) => rank(r, p.percentile) > micros(p.budgetMs))
  let unstable = over.some((v) => v !== over[0])
  let spread = 0
  for (const r of [...series, pooled]) {
    const range = (r.at(-1) - r[0]) * 100
    const median = rank(r, 50)
    if (range > p.maxSpreadPct * median) unstable = true
    spread = Math.max(spread, range / median)
  }
  return { ...stats, value, spreadPct: spread, ...(unstable && { reason: 'unstable' }) }
}

export function pixelChange(p, pixels, i) {
  if (masked(p, i)) return 'masked'
  for (let j = i * 3; j < i * 3 + 3; j++) {
    if (Math.abs(parseInt(p.reference[j], 16) - parseInt(pixels[j], 16)) > p.threshold) return 'changed'
  }
  return 'same'
}
function visualMetrics({ pixels, durationsMs }, p) {
  const stats = { samples: durationsMs.length, costMs: totalMs(durationsMs) }
  if (stats.samples < p.minSamples) return { ...stats, reason: 'insufficient_samples' }
  let compared = 0,
    value = 0,
    left = p.width,
    top = p.height,
    right = 0,
    bottom = 0
  for (let i = 0; i < p.width * p.height; i++) {
    const change = pixelChange(p, pixels, i)
    if (change === 'masked') continue
    compared++
    if (change !== 'changed') continue
    value++
    const x = i % p.width,
      y = Math.floor(i / p.width)
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  const bounds = value ? { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } : null
  return { ...stats, value, compared, bounds }
}

// Recebe uma observação já validada e mascarada. Sem equivalência não existe comparação.
export function profileMetric(value, { contract, expected }) {
  const performance = contract.type === 'performance'
  if (!sameEnvironment(expected.environment, value.environment))
    return {
      reason: 'environment_mismatch',
      costMs: totalMs(performance ? value.runs.flat() : value.durationsMs),
    }
  const m = performance ? latencyMetrics(value, expected) : visualMetrics(value, expected)
  return { ...m, passed: !m.reason && m.value <= (performance ? expected.budgetMs : expected.maxChanged) }
}
