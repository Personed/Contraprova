import { execFileSync } from 'node:child_process'
import { realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { usesProfile, combineProfile } from './profiles.mjs'
import { repetitionKey, readMeasurement, STRUCTURED, validError, validateValue } from './measurement.mjs'
import { FORMAT, indices, validate } from './matrix.mjs'
import { planCoverage, validatePlan, expandCoverage, coverageResult, orderedRows } from './coverage.mjs'
import { artifactKey } from './artifacts.mjs'

// Exclusivo da CLI local. O processo web nunca importa este módulo.
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no' }
for (const k of [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
])
  delete env[k]
const command = (cmd, args, cwd, timeout = 30000) =>
  execFileSync(cmd, args, {
    cwd,
    env,
    timeout,
    maxBuffer: 256 * 1024,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }).trim()
export function git(cwd, ...args) {
  return command(
    'git',
    [
      '-c',
      'user.name=Counter',
      '-c',
      'user.email=local@example.invalid',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'rerere.enabled=false',
      '-c',
      'merge.autoStash=false',
      '-C',
      cwd,
      ...args,
    ],
    cwd,
  )
}
export function scan({ probe, measure, expected, rule, unit, timeout = 15000, ...options }) {
  const script = measure ? null : realpathSync(probe)
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 300000)
    throw Error('Limite por medição de 100 a 300000 ms.')
  const read = measure || ((cwd) => command(process.execPath, [script], cwd, timeout))
  return scanBatch({ ...options, rules: [{ expected, rule, unit, measure: read }] })[0]
}

function gitPack(cwd, args, input, maxBuffer) {
  return execFileSync('git', args, {
    cwd,
    env,
    input,
    maxBuffer,
    timeout: 30000,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

// Reidratar objetos verificados em um repositório descartável. Nunca copiar a
// pasta de um teste anterior nem gravar o artefato depois de chamar o adaptador.
function prepareTree(scratch, cwd, source, artifacts, timing) {
  const [base, ...changes] = source
  const cache = changes.length && artifacts?.cache
  const key = cache && artifactKey({ ...artifacts.identity, source })
  if (cache) {
    try {
      const entry = cache.get(key)
      if (entry) {
        gitPack(scratch, ['index-pack', '--stdin', '--strict'], entry.pack, 1024)
        const tip = git(scratch, 'rev-parse', '--verify', '--end-of-options', entry.tip + '^{commit}')
        git(scratch, 'worktree', 'add', '-q', '--detach', cwd, tip)
        if (timing) timing.cacheHits = (timing.cacheHits ?? 0) + 1
        return
      }
    } catch {
      try {
        cache.remove(key)
      } catch {}
      rmSync(cwd, { recursive: true, force: true })
      git(scratch, 'worktree', 'prune', '--expire', 'now')
    }
    if (timing) timing.cacheMisses = (timing.cacheMisses ?? 0) + 1
  }
  git(scratch, 'worktree', 'add', '-q', '--detach', cwd, base)
  for (const change of changes) git(cwd, 'merge', '--no-edit', '--no-ff', '-q', change)
  if (cache) {
    try {
      const tip = git(cwd, 'rev-parse', 'HEAD')
      // A base e os commits de origem já foram buscados. Guardar só o que o
      // merge acrescentou, inclusive os objetos das integrações intermediárias.
      const input = [tip, ...source.map((sha) => '^' + sha), ''].join('\n')
      const pack = gitPack(
        cwd,
        ['pack-objects', '--stdout', '--revs'],
        input,
        Math.min(cache.maxBytes, 16 * 1024 * 1024),
      )
      cache.put(key, { tip, pack })
    } catch {
      // Falta de espaço ou artefato acima do limite não invalida a árvore atual.
    }
  }
}

// Cada chamada pertence a um único trabalho. Só agrupar adaptadores isolados
// que montam a árvore somente para leitura. Nenhum veredito é reutilizado.
export function scanBatch({
  repo,
  base,
  branches,
  rules,
  repeat = 1,
  onError = () => {},
  timing,
  observeTree,
  coverage,
  plan,
  stateMask,
  artifacts,
}) {
  if (!Array.isArray(branches) || branches.length < 1 || branches.length > 5)
    throw Error('Use de uma a cinco branches.')
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5) throw Error('Repetições válidas de 1 a 5.')
  if (!Array.isArray(rules) || !rules.length || rules.some((r) => typeof r.measure !== 'function'))
    throw Error('Informe as medições.')
  const src = realpathSync(repo)
  const refs = [base, ...branches].map((ref) =>
    git(src, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'),
  )
  const schedule = plan
    ? validatePlan(plan, branches.length, rules.length)
    : planCoverage(branches.length, coverage, rules.length)
  const distributed = stateMask !== undefined
  if (distributed && (!plan || !schedule.universe.includes(stateMask)))
    throw Error('Estado de execução inválido.')
  const reports = rules.map(({ rule, unit, expected, contract, ruleRevision }) => {
    const result = { format: FORMAT, rule, unit, expected, branches, commits: refs, repeat, rows: [] }
    if (contract !== undefined || ruleRevision !== undefined)
      Object.assign(result, { format: STRUCTURED, contract, ruleRevision })
    validate({ ...result, rows: schedule.universe.map((mask) => ({ mask, value: null, error: 'probe' })) })
    return result
  })
  const scratch = mkdtempSync(join(tmpdir(), 'counter-'))
  try {
    git(scratch, 'init', '-q')
    git(scratch, 'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--', src, ...new Set(refs))
    function measureState(mask, active) {
      const cwd = join(scratch, 'run-' + mask)
      try {
        try {
          const source = [refs[0], ...indices(mask).map((i) => refs[i + 1])]
          prepareTree(scratch, cwd, source, artifacts, timing)
        } catch (error) {
          onError(mask, 'merge', String(error.stderr || error.message).slice(-500))
          for (const i of active) reports[i].rows.push({ mask, value: null, error: 'merge' })
          return
        }
        // A instrumentação opcional mede apenas o exemplo sintético no benchmark.
        if (observeTree) observeTree(scratch, cwd, mask)
        for (const i of active) {
          const { measure } = rules[i]
          const start = performance.now()
          try {
            const values = Array.from({ length: repeat }, () => readMeasurement(measure(cwd), reports[i]))
            const { contract, expected } = reports[i]
            if (usesProfile(contract)) {
              const value = validateValue(combineProfile(values, contract.type), contract, expected, repeat)
              reports[i].rows.push({ mask, value })
              continue
            }
            const first = repetitionKey(values[0], reports[i])
            reports[i].rows.push(
              values.every((v) => v === values[0] || repetitionKey(v, reports[i]) === first)
                ? { mask, value: values[0] }
                : { mask, value: null, error: 'unstable' },
            )
          } catch (error) {
            const structured = reports[i].contract
            const code =
              error.code === 'ENOBUFS' ? 'output_limit' : error.code === 'ETIMEDOUT' ? 'timeout' : error.code
            const reason = structured && validError(code, structured) ? code : 'probe'
            onError(mask, reason, structured ? reason : String(error.stderr || error.message).slice(-500))
            reports[i].rows.push({ mask, value: null, error: reason })
          } finally {
            if (timing) timing.probeMs += performance.now() - start
          }
        }
      } finally {
        rmSync(cwd, { recursive: true, force: true })
      }
    }
    const all = rules.map((_, i) => i)
    if (distributed) {
      measureState(stateMask, all)
      return reports
    }
    for (const mask of schedule.initial) measureState(mask, all)
    const extra = new Map()
    for (const [i, report] of reports.entries()) {
      for (const mask of expandCoverage(schedule, report)) {
        if (!extra.has(mask)) extra.set(mask, [])
        extra.get(mask).push(i)
      }
    }
    for (const [mask, active] of extra) measureState(mask, active)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  return reports.map((report) => {
    const seen = new Set(report.rows.map((r) => r.mask))
    for (const mask of schedule.universe)
      if (!seen.has(mask)) report.rows.push({ mask, value: null, error: 'not_selected' })
    const result = validate(report)
    if (schedule.mode !== 'exhaustive') {
      result.coverage = coverageResult(schedule, result)
      result.rows = orderedRows(schedule, result, result.coverage.expanded)
    }
    return result
  })
}
