import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs'
import { tmpdir, arch, platform } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { branches, createRepo } from '../example/build.mjs'
import { scanBatch } from '../lib/runner.mjs'
import { analyze } from '../lib/matrix.mjs'

// Apenas o exemplo sintético do pacote. Nunca executar código de PR no host.
const self = fileURLToPath(import.meta.url)
const adapter = fileURLToPath(new URL('../example/adapter.mjs', import.meta.url))
function sample(repo, count, size, share) {
  let calls = 0,
    treeBytes = 0
  const timing = { probeMs: 0 }
  const rules = Array.from({ length: size }, (_, i) => {
    const expected = 1200 + i
    return {
      rule: 'Consumo ' + i,
      unit: 'tokens',
      expected,
      measure(cwd) {
        if (calls++ === 0) treeBytes = readdirSync(cwd).reduce((n, f) => n + statSync(join(cwd, f)).size, 0)
        return execFileSync(process.execPath, [adapter], {
          cwd,
          encoding: 'utf8',
          input: JSON.stringify({ total: expected }),
          timeout: 10000,
        }).trim()
      },
    }
  })
  const start = performance.now()
  const batches = share ? [rules] : rules.map((r) => [r])
  const reports = batches.flatMap((batch) =>
    scanBatch({ repo, base: 'main', branches: branches.slice(0, count), rules: batch, repeat: 2, timing }),
  )
  const ms = performance.now() - start
  assert.equal(calls, size * (1 << count) * 2)
  return {
    reports,
    metrics: {
      ms: Math.round(ms),
      gitMs: Math.round(ms - timing.probeMs),
      calls,
      trees: batches.length * (1 << count),
      maxRssKiB: process.resourceUsage().maxRSS,
      treeBytes,
    },
  }
}
if (process.argv[2] === '--sample') {
  const [repo, count, size, mode] = process.argv.slice(3)
  console.log(JSON.stringify(sample(repo, Number(count), Number(size), mode === 'batch')))
} else {
  const home = mkdtempSync(join(tmpdir(), 'counter-bench-'))
  const repo = join(home, 'example')
  try {
    createRepo(repo)
    const results = []
    for (const [count, size] of [
      [1, 1],
      [1, 3],
      [3, 3],
      [5, 3],
    ]) {
      for (let pass = 0; pass < 5; pass++) {
        const pair = {}
        for (const mode of pass % 2 ? ['batch', 'single'] : ['single', 'batch']) {
          pair[mode] = JSON.parse(
            execFileSync(process.execPath, [self, '--sample', repo, String(count), String(size), mode], {
              encoding: 'utf8',
            }),
          )
        }
        assert.deepEqual(pair.single.reports, pair.batch.reports)
        for (const report of pair.batch.reports) assert.equal(analyze(report).unknown.length, 0)
        results.push({ count, size, pass, single: pair.single.metrics, batch: pair.batch.metrics })
      }
    }
    console.log(
      JSON.stringify(
        {
          node: process.version,
          platform: platform(),
          arch: arch(),
          git: execFileSync('git', ['--version'], { encoding: 'utf8' }).trim(),
          results,
        },
        null,
        2,
      ),
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
