// Mesmo cálculo no executor, servidor, painel e laboratório offline.
export const qualityProfile = (type) => type === 'latency' || type === 'visual'
export const qualityReasons = {
  environment_mismatch: 'Ambiente incompatível',
  insufficient_samples: 'Amostras insuficientes',
  unstable: 'Variação entre amostras ou repetições',
}

function qualityCheck(ok, code = 'invalid_output') {
  if (!ok) throw Object.assign(new TypeError(code), { code })
}
const inRange = (n, min, max) => Number.isInteger(n) && n >= min && n <= max
function exactFields(obj, keys) {
  qualityCheck(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).length === keys.length &&
      keys.every((k) => Object.hasOwn(obj, k)),
  )
}
const environmentId = (id, max = 56) =>
  typeof id === 'string' && id.length <= max && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)
const displayKeys = ['platform', 'browser', 'fonts', 'scale', 'width', 'height']
function checkDisplay(e) {
  exactFields(e, displayKeys)
  qualityCheck(
    environmentId(e.platform, 32) &&
      environmentId(e.browser, 40) &&
      /\d+\.\d+/.test(e.browser) &&
      typeof e.fonts === 'string' &&
      /^[a-f0-9]{64}$/.test(e.fonts) &&
      [1, 1.25, 1.5, 2, 3, 4].includes(e.scale) &&
      inRange(e.width, 1, 8192) &&
      inRange(e.height, 1, 8192),
  )
}

export function maskedCell(index, p) {
  const x = index % p.columns,
    y = Math.floor(index / p.columns)
  return p.masks.some((m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height)
}

function checkedPixels(pixels, p) {
  qualityCheck(
    typeof pixels === 'string' && pixels.length === 6 * p.columns * p.rows && /^[0-9a-f]+$/.test(pixels),
  )
  return pixels.replace(/.{6}/g, (color, at) => (maskedCell(at / 6, p) ? '000000' : color))
}

export function validateQualityPolicy(type, p) {
  if (type === 'latency') {
    exactFields(p, ['environment', 'warmup', 'samples', 'p50Us', 'p95Us', 'maxSpreadPct'])
    qualityCheck(
      environmentId(p.environment) &&
        inRange(p.warmup, 1, 10) &&
        inRange(p.samples, 20, 100) &&
        inRange(p.p50Us, 1, 9999999) &&
        inRange(p.p95Us, p.p50Us, 9999999) &&
        inRange(p.maxSpreadPct, 0, 100),
    )
    return
  }
  exactFields(p, ['environment', 'columns', 'rows', 'masks', 'tolerance', 'maxChanged', 'pixels'])
  checkDisplay(p.environment)
  qualityCheck(
    inRange(p.columns, 1, p.environment.width) &&
      inRange(p.rows, 1, p.environment.height) &&
      p.columns * p.rows <= 128 &&
      inRange(p.tolerance, 0, 254) &&
      Array.isArray(p.masks) &&
      p.masks.length <= 8,
  )
  for (const m of p.masks) {
    exactFields(m, ['x', 'y', 'width', 'height'])
    qualityCheck(
      inRange(m.x, 0, p.columns - 1) &&
        inRange(m.y, 0, p.rows - 1) &&
        inRange(m.width, 1, p.columns - m.x) &&
        inRange(m.height, 1, p.rows - m.y),
    )
  }
  // Impedir inclusive que a referência aprovada guarde cores de uma área excluída.
  qualityCheck(checkedPixels(p.pixels, p) === p.pixels)
  const { visible } = visualStats(p, p)
  qualityCheck(inRange(p.maxChanged, 0, visible - 1))
}

function visualStats(value, p) {
  let visible = 0
  const changed = []
  for (let i = 0; i < p.rows * p.columns; i++) {
    if (maskedCell(i, p)) continue
    visible++
    for (let offset = i * 6; offset < i * 6 + 6; offset += 2) {
      const channel = (pixels) => parseInt(pixels.slice(offset, offset + 2), 16)
      if (Math.abs(channel(value.pixels) - channel(p.pixels)) > p.tolerance) {
        changed.push(i)
        break
      }
    }
  }
  return { visible, changed, passed: changed.length <= p.maxChanged }
}

function latencyStats({ series }, p) {
  let costUs = 0
  const samples = series.map((batch) => {
    costUs += batch.reduce((sum, n) => sum + n, 0)
    const sorted = batch.slice(p.warmup).sort((a, b) => a - b)
    const rank = (q) => sorted[Math.ceil((q * sorted.length) / 100) - 1]
    const median = rank(50),
      tail = rank(95)
    return { median, tail, passed: median <= p.p50Us && tail <= p.p95Us }
  })
  const medians = samples.map((s) => s.median),
    tails = samples.map((s) => s.tail)
  const p50Us = Math.max(...medians),
    p95Us = Math.max(...tails)
  // Comparar por produtos inteiros, sem arredondar para exibição.
  const spreads = [
    ...samples.map((s) => [s.median, s.tail]),
    [Math.min(...medians), p50Us],
    [Math.min(...tails), p95Us],
  ]
  const unstable =
    spreads.some(([low, high]) => (high - low) * 100 > low * p.maxSpreadPct) ||
    samples.some((s) => s.passed !== samples[0].passed)
  const spreadPct = Math.max(...spreads.map(([low, high]) => ((high - low) * 100) / low))
  return {
    p50Us,
    p95Us,
    spreadPct,
    unstable,
    costUs,
    count: series.length * p.samples,
    passed: !unstable && samples[0].passed,
  }
}

export function qualityStats(value, report) {
  return report.contract.type === 'latency'
    ? latencyStats(value, report.expected)
    : visualStats(value, report.expected)
}

// Uma chamada ao adaptador fornece exatamente uma série. A matriz conserva todas as repetições.
export function normalizeQuality(value, type, p, repeat) {
  if (type === 'visual') {
    exactFields(value, ['environment', 'pixels'])
    checkDisplay(value.environment)
    qualityCheck(
      displayKeys.every((k) => p.environment[k] === value.environment[k]),
      'environment_mismatch',
    )
    return { environment: p.environment, pixels: checkedPixels(value.pixels, p) }
  }
  exactFields(value, ['environment', 'series'])
  qualityCheck(environmentId(value.environment))
  qualityCheck(value.environment === p.environment, 'environment_mismatch')
  const { series } = value
  qualityCheck(Array.isArray(series) && series.length <= repeat)
  qualityCheck(series.length === repeat, 'insufficient_samples')
  for (const batch of series) {
    qualityCheck(
      Array.isArray(batch) &&
        batch.length <= p.warmup + p.samples &&
        batch.every((n) => inRange(n, 1, 9999999)),
    )
    qualityCheck(batch.length === p.warmup + p.samples, 'insufficient_samples')
  }
  qualityCheck(!latencyStats(value, p).unstable, 'unstable')
  return value
}

export function qualityLabel(value, report) {
  if (!value) return '—'
  const p = report.expected
  if (report.contract.type === 'latency') {
    const s = value === p ? p : latencyStats(value, p)
    return 'p50 ' + s.p50Us + ' µs · p95 ' + s.p95Us + ' µs'
  }
  const s = visualStats(value, p)
  return (value === p ? 'Até ' + p.maxChanged : s.changed.length) + ' de ' + s.visible + ' células'
}

// Reduz o quadro em memória. O adaptador envia só as médias RGB das células visíveis.
export function sampleFrame(rgba, width, height, policy) {
  const { columns, rows, environment } = policy
  checkDisplay(environment)
  qualityCheck(
    width === Math.round(environment.width * environment.scale) &&
      height === Math.round(environment.height * environment.scale),
    'environment_mismatch',
  )
  qualityCheck(
    inRange(columns, 1, width) &&
      inRange(rows, 1, height) &&
      columns * rows <= 128 &&
      inRange(width, columns, 32768) &&
      inRange(height, rows, 32768) &&
      (rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) &&
      rgba.length === width * height * 4,
  )
  const sums = Array.from({ length: columns * rows }, () => [0, 0, 0, 0])
  for (let y = 0; y < height; y++) {
    const line = Math.floor((y * rows) / height) * columns
    for (let x = 0; x < width; x++) {
      const cell = sums[line + Math.floor((x * columns) / width)]
      const at = 4 * (y * width + x)
      for (let c = 0; c < 3; c++) cell[c] += rgba[at + c]
      cell[3]++
    }
  }
  return sums
    .map((cell, i) =>
      maskedCell(i, policy)
        ? '000000'
        : cell
            .slice(0, 3)
            .map((n) =>
              Math.round(n / cell[3])
                .toString(16)
                .padStart(2, '0'),
            )
            .join(''),
    )
    .join('')
}
