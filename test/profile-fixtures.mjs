// Marcadores sintéticos. O último pixel é um relógio mascarado.
export const performanceRule = {
  name: 'Tempo da busca',
  unit: 'ms',
  input: { kind: 'latency' },
  contract: { version: 2, type: 'performance' },
  expected: {
    environment: { platform: 'linux-x64', runtime: 'node-24.0.0', machine: 'ci-2cpu' },
    warmup: 1,
    minSamples: 5,
    percentile: 95,
    budgetMs: 10,
    maxSpreadPct: 20,
  },
}
export const visualRule = {
  name: 'Posição do botão',
  unit: 'px',
  input: { kind: 'layout' },
  contract: { version: 2, type: 'visual' },
  expected: {
    environment: {
      platform: 'linux-x64',
      browser: 'chromium-140.0.7339.16',
      scale: 1,
      fonts: 'a'.repeat(64),
    },
    width: 3,
    height: 2,
    masks: [{ x: 2, y: 1, width: 1, height: 1 }],
    reference: 'fff000000fff000000',
    threshold: 1,
    maxChanged: 0,
    minSamples: 2,
  },
}
export const shifted = '000fff000000fffabc'
export const times = (ms, n = 5) => [100, ...Array(n).fill(ms)]
export const timing = (...runs) => ({ environment: performanceRule.expected.environment, runs })
export const frame = (pixels, durationsMs = [5, 6]) => ({
  environment: visualRule.expected.environment,
  pixels,
  durationsMs,
})
