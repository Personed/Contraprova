import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir, arch, platform } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { branches, createRepo } from '../example/build.mjs'
import { scanBatch } from '../lib/runner.mjs'
import { analyze } from '../lib/matrix.mjs'

// Somente a fixture do pacote. O processo filho cria o repositório sintético e nunca recebe caminhos de clientes.
const self = fileURLToPath(import.meta.url)
const adapter = fileURLToPath(new URL('../example/adapter.mjs', import.meta.url))
const modes = ['single', 'batch', 'compiled']
const scenarios = [
  [1, 1],
  [1, 3],
  [3, 3],
  [5, 3],
]
const digest = (data) => createHash('sha256').update(data).digest('hex')
function bytes(path) {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) return 0 // O Git pode remover arquivos transitórios durante a amostragem.
  if (!entry.isDirectory()) return entry.size
  return readdirSync(path).reduce((total, file) => total + bytes(join(path, file)), 0)
}
// Evitar descartar o cache global da máquina. O conselho vale só para a cópia privada.
function cool(repo) {
  if (platform() !== 'linux') return false
  execFileSync('python3', [
    '-c',
    `import os,sys
for path,dirs,files in os.walk(sys.argv[1]):
 for name in files:
  with open(os.path.join(path,name),'rb') as f:
   os.fsync(f.fileno())
   os.posix_fadvise(f.fileno(),0,0,os.POSIX_FADV_DONTNEED)`,
    repo,
  ])
  return true
}
function sample(repo, count, size, mode, engine) {
  const cache = mkdtempSync(join(tmpdir(), 'counter-cache-'))
  const timing = { probeMs: 0 }
  let calls = 0,
    scratchBytes = 0,
    artifactDir,
    overhead = 0
  const observeTree = (scratch, cwd, mask) => {
    const mark = performance.now()
    scratchBytes = Math.max(scratchBytes, bytes(scratch))
    overhead += performance.now() - mark
    if (mode === 'compiled') {
      const source = readdirSync(cwd)
        .filter((x) => x !== '.git')
        .sort()
        .map((name) => [name, digest(readFileSync(join(cwd, name)))])
      // Um diretório por estado, dentro da invocação. Nenhuma leitura de artefatos alheios.
      artifactDir = join(cache, digest(JSON.stringify([mask, source, engine])))
    }
  }
  const rules = Array.from({ length: size }, (_, i) => {
    const expected = 1200 + i
    return {
      rule: 'Consumo ' + i,
      unit: 'tokens',
      expected,
      measure(cwd) {
        calls++
        const env = { PATH: process.env.PATH }
        if (artifactDir) env.NODE_COMPILE_CACHE = artifactDir
        return execFileSync(process.execPath, [adapter], {
          cwd,
          encoding: 'utf8',
          env,
          input: JSON.stringify({ total: expected }),
          timeout: 10000,
        }).trim()
      },
    }
  })
  try {
    const start = performance.now()
    const batches = mode === 'single' ? rules.map((r) => [r]) : [rules]
    const reports = batches.flatMap((batch) =>
      scanBatch({
        repo,
        base: 'main',
        branches: branches.slice(0, count),
        rules: batch,
        repeat: 2,
        timing,
        observeTree,
      }),
    )
    const elapsed = performance.now() - start - overhead
    const compileBytes = bytes(cache)
    assert.equal(calls, size * (1 << count) * 2)
    assert.equal(compileBytes > 0, mode === 'compiled')
    for (const report of reports) assert.equal(analyze(report).unknown.length, 0)
    return {
      reports,
      metrics: {
        ms: Math.round(elapsed),
        gitMs: Math.round(elapsed - timing.probeMs),
        calls,
        trees: batches.length * (1 << count),
        maxRssKiB: process.resourceUsage().maxRSS,
        scratchBytes,
        compileBytes,
      },
    }
  } finally {
    rmSync(cache, { recursive: true, force: true })
  }
}
function pair(count, size, mode) {
  const home = mkdtempSync(join(tmpdir(), 'counter-bench-'))
  try {
    // O mesmo conteúdo e as mesmas datas de Git dão os mesmos commits em processos distintos.

    const repo = join(home, 'repo')
    createRepo(join(home, 'source'))
    cpSync(join(home, 'source'), repo, { recursive: true })
    const engine = {
      runtime: digest(readFileSync(process.execPath)),
      node: process.version,
      v8: process.versions.v8,
      adapter: digest(readFileSync(adapter)),
      flags: process.execArgv,
      arch: arch(),
    }
    const advised = cool(repo)
    const cold = sample(repo, count, size, mode, engine)
    const warm = sample(repo, count, size, mode, engine)
    assert.deepEqual(cold.reports, warm.reports)
    return { advised, reports: cold.reports, cold: cold.metrics, warm: warm.metrics }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
if (process.argv[2] === '--sample') {
  const [scenario, mode] = process.argv.slice(3)
  assert.ok(modes.includes(mode))
  console.log(JSON.stringify(pair(...scenarios[Number(scenario)], mode)))
} else {
  const results = []
  for (const [scenario, [count, size]] of scenarios.entries()) {
    for (let pass = 0; pass < 5; pass++) {
      const record = { count, size, pass }
      let expected
      for (let i = 0; i < modes.length; i++) {
        const mode = modes[(i + pass) % modes.length]
        const result = JSON.parse(
          execFileSync(process.execPath, [self, '--sample', String(scenario), mode], {
            encoding: 'utf8',
            env: {
              ...process.env,
              GIT_CONFIG_COUNT: '1',
              GIT_CONFIG_KEY_0: 'maintenance.auto',
              GIT_CONFIG_VALUE_0: 'false',
              GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z',
              GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z',
            },
          }),
        )
        expected ??= result.reports
        assert.deepEqual(result.reports, expected)
        record[mode] = { cold: result.cold, warm: result.warm }
        record.advised = result.advised
      }
      results.push(record)
      console.error('Verificado', count, size, pass + 1)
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
}
