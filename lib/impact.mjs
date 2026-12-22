import { createHash } from 'node:crypto'
import { posix } from 'node:path'

export const format = 'counter-impact/2'
export const legacyFormat = 'counter-impact/1'
export const maxDepth = 8
export const destinations = [
  'rule',
  'test',
  'migration',
  'dynamic',
  'route',
  'event',
  'table',
  'file',
  'import',
  'symbol',
]
export const isSha = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
const secret =
  /cp[mrv]?_[a-zA-Z0-9_-]{43}|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|(?:^|[./_-])(?:secrets?|credentials?|passwords?|private[-_]?key|tokens?)(?:[./_-]|$)/i
const ignored = /^(?:node_modules|vendor|dist|build|coverage|target|venv|__pycache__|out|generated)$/i
export const supported = (path) =>
  typeof path === 'string' &&
  path.length <= 240 &&
  /\.(?:[cm]?[jt]sx?|py|go|rs|sql)$/i.test(path) &&
  !secret.test(path) &&
  path
    .split('/')
    .every((part) => /^[\p{L}\p{N}_@+-][\p{L}\p{N}_@+.() -]{0,99}$/u.test(part) && !ignored.test(part))
export function fileKind(path, facts = []) {
  if (/(?:^|\/)(?:migrations?|alembic)\//i.test(path)) return 'migration'
  if (
    facts.some(([kind]) => kind === 'test') ||
    /(?:^|\/)test_[^/]+\.py$|(?:^|[./_])(?:test|tests|spec)\.[^.]+$/i.test(path)
  )
    return 'test'
  return 'file'
}
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
export const catalog = (files) =>
  createHash('sha256')
    .update(JSON.stringify(files.toSorted(byPath).map((f) => [f.path, f.blob])))
    .digest('hex')
const patterns = {
  test: /^case$/,
  symbol: /^[\w$]+$/,
  import: /^[\w.@/+-]+$/,
  lazy: /^[\w.@/+-]+$/,
  dynamic: /^(import|route|event|table)$/,
  route: /^\/[\w./:{}*-]*$/,
  request: /^\/[\w./:{}*-]*$/,
  emit: /^[\w.:-]+$/,
  listen: /^[\w.:-]+$/,
  table: /^[\w.]+$/,
}
export function validFact(fact) {
  if (!Array.isArray(fact) || fact.length !== 3) return false
  const [type, name, line] = fact
  return (
    typeof type === 'string' &&
    Object.hasOwn(patterns, type) &&
    typeof name === 'string' &&
    name.length <= 160 &&
    !secret.test(name) &&
    patterns[type].test(name) &&
    Number.isSafeInteger(line) &&
    line > 0 &&
    line <= 262145
  )
}
function requireIndex(ok, message = 'Índice de impacto inválido.') {
  if (!ok) throw new Error(message)
}
function fields(value, keys) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}
// A base é imutável. As arestas são resolvidas contra os caminhos da nova árvore, inclusive para imports inalterados.
export function materialize(index, previous) {
  requireIndex(
    fields(index, ['format', 'sha', 'base', 'files', 'removed', 'catalog']) &&
      (index.format === format || index.format === legacyFormat) &&
      isSha(index.sha),
  )
  const { sha, base, files, removed } = index
  requireIndex(
    base === null ? !previous : isSha(base) && base !== sha && base === previous?.sha,
    'Revisão base ausente ou incompatível.',
  )
  // O delta não relê arquivos inalterados. Misturar extratores manteria
  // arestas que uma reconstrução completa da nova revisão descartaria.
  requireIndex(
    !previous || index.format === (previous.format ?? legacyFormat),
    'A base usa outra versão do coletor. Gere um índice completo deste novo SHA, sem --base.',
  )
  requireIndex(
    Array.isArray(files) &&
      files.length <= 500 &&
      Array.isArray(removed) &&
      removed.length <= 500 &&
      (base || !removed.length),
  )
  const items = new Map(previous?.files.map((f) => [f.path, f]))
  const touched = new Set()
  for (const path of removed) {
    requireIndex(supported(path) && items.delete(path), 'Remoção inválida.')
    touched.add(path)
  }
  for (const file of files) {
    requireIndex(
      fields(file, ['path', 'blob', 'facts']) &&
        supported(file.path) &&
        !touched.has(file.path) &&
        isSha(file.blob) &&
        file.blob.length === sha.length,
    )
    requireIndex(Array.isArray(file.facts) && file.facts.every(validFact), 'Metadado de impacto inválido.')
    touched.add(file.path)
    items.set(file.path, { path: file.path, blob: file.blob, facts: file.facts })
  }
  const current = [...items.values()].sort(byPath)
  requireIndex(
    current.length <= 500 && current.reduce((n, f) => n + f.facts.length, 0) <= 5000,
    'O índice excede 500 arquivos ou 5.000 referências.',
  )
  requireIndex(
    catalog(current) === index.catalog,
    'O catálogo não corresponde à revisão. Refaça o índice completo.',
  )
  return { sha, format: index.format, files: current }
}

const moduleExtensions = ['.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.mts', '.cts']
const typescriptSources = new Map([
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
])

function resolveImport(paths, source, name) {
  if (!name.startsWith('./') && !name.startsWith('../')) return { targets: [] }
  const dir = posix.dirname(source)
  const root = posix.join(dir, name)
  const found = (choices) => choices.filter((file) => paths.has(file))
  // O coletor grava "mod x;" como "./x.rs". O diretório de um módulo
  // comum começa no seu nome, ao contrário da raiz da crate e de mod.rs.
  if (source.endsWith('.rs') && /^\.\/\w+\.rs$/.test(name)) {
    const parent = posix.basename(source, '.rs')
    const entry =
      ['lib', 'main', 'mod', 'build'].includes(parent) ||
      /(?:^|\/)(?:src\/bin|tests|examples|benches)$/.test(dir)
    const child = posix.join(dir, entry ? '' : parent, name.slice(2, -3))
    return { targets: found([child + '.rs', child + '/mod.rs']) }
  }
  if (paths.has(root)) return { targets: [root] }
  if (source.endsWith('.py')) return { targets: found([root + '.py', posix.join(root, '__init__.py')]) }
  if (source.endsWith('.rs')) return { targets: found([root + '.rs', posix.join(root, 'mod.rs')]) }
  // Não conhecemos a configuração do compilador. A extensão emitida é
  // apenas um indício de um arquivo TypeScript quando o literal não existe.
  const directory = name.endsWith('/')
  const ext = posix.extname(root)
  const replacements = typescriptSources.get(ext)
  if (!directory && replacements && /\.(?:[cm]?ts|tsx)$/.test(source)) {
    const targets = found(replacements.map((s) => root.slice(0, -ext.length) + s))
    if (targets.length) return { targets, substitution: true }
  }
  const targets = []
  const index = posix.join(root, 'index')
  for (const suffix of moduleExtensions) {
    if (!directory && paths.has(root + suffix)) targets.push(root + suffix)
    if (paths.has(index + suffix)) targets.push(index + suffix)
  }
  return { targets }
}

const fileKey = (path) => 'file:' + path

// Percorrer a dependência no sentido do impacto. De um módulo para quem o importa.
function impactGraph(snapshot, paths, rules, start) {
  const graph = new Map()
  function edge(from, to, kind, label, relation, at, line, uncertain = false, extra = {}) {
    if (!graph.has(from)) graph.set(from, [])
    graph.get(from).push({ to, step: { kind, label, relation, at, line, uncertain, ...extra } })
  }
  for (const { path, facts } of snapshot.files) {
    const key = fileKey(path)
    const category = fileKind(path, facts)
    for (const [kind, label, line] of facts) {
      if (kind === 'test' || (kind === 'symbol' && path !== start)) continue
      if (kind === 'import' || kind === 'lazy') {
        const { targets, substitution } = resolveImport(paths, path, label)
        const dependency = targets.length === 1 ? targets[0] : null
        const resolution = targets.length > 1 ? 'ambiguous' : substitution ? 'substitution' : null
        const details = resolution ? { resolution, specifier: label } : {}
        const uncertain = !dependency || kind === 'lazy' || Boolean(substitution)
        if (path === start && dependency !== start)
          edge(
            key,
            'import:' + path + ':' + line + ':' + label,
            'import',
            dependency || label,
            kind,
            path,
            line,
            uncertain,
            details,
          )
        // O import continua sendo uma declaração só. No sentido inverso,
        // qualquer candidato pode afetar o importador e as regras ligadas a ele.
        for (const candidate of targets)
          edge(
            fileKey(candidate),
            key,
            category,
            path,
            kind === 'lazy' ? 'lazyBy' : 'importedBy',
            path,
            line,
            uncertain,
            details,
          )
      } else if (kind === 'symbol' || kind === 'dynamic') {
        edge(
          key,
          kind + ':' + path + ':' + line + ':' + label,
          kind,
          label,
          kind,
          path,
          line,
          kind === 'dynamic',
        )
      } else {
        const type = kind === 'emit' || kind === 'listen' ? 'event' : kind === 'request' ? 'route' : kind
        const resource = type + ':' + label
        edge(key, resource, type, label, kind, path, line, kind === 'table')
        // A igualdade do nome de um recurso é uma indicação, não comprova uma chamada.
        edge(resource, key, category, path, kind, path, line, true)
      }
    }
  }
  for (const rule of rules.toSorted((a, b) => a.id.localeCompare(b.id))) {
    const details = { ruleId: rule.id, ruleRevision: rule.ruleRevision }
    if (paths.has(rule.test))
      edge(
        fileKey(rule.test),
        'rule:' + rule.id,
        'rule',
        rule.name,
        'testedBy',
        rule.test,
        null,
        false,
        details,
      )
    for (const event of rule.events || [])
      edge('event:' + event, 'rule:' + rule.id, 'rule', rule.name, 'observes', event, null, true, details)
  }
  return graph
}

function reachable(graph, roots) {
  // Busca em largura. Uma rota incerta curta ainda pode levar a outro destino
  // dentro do limite. Só a substituímos se também houver um caminho estático.
  const queue = [...roots].map((to) => ({ to, steps: [], uncertain: false }))
  const best = new Map()
  for (const current of queue) {
    if (current.steps.length === maxDepth) continue
    for (const { to, step } of graph.get(current.to) || []) {
      const uncertain = current.uncertain || step.uncertain
      const known = best.get(to)
      if (roots.has(to) || (known && (!known.uncertain || uncertain))) continue
      const path = { steps: [...current.steps, step], uncertain }
      best.set(to, path)
      queue.push({ to, ...path })
    }
  }
  return best.values()
}

export function traceImpact(snapshot, start, rules) {
  const paths = new Set(snapshot.files.map((f) => f.path))
  requireIndex(paths.has(start), 'Arquivo fora desta revisão.')
  const graph = impactGraph(snapshot, paths, rules, start)
  const results = reachable(graph, new Set([fileKey(start)]))
  const rank = (p) => destinations.indexOf(p.steps.at(-1).kind)
  return [...results].sort((a, b) => rank(a) - rank(b) || a.steps.length - b.steps.length)
}

// Cada origem começa na profundidade zero. A seleção precisa apenas da união
// dos destinos e da certeza do melhor caminho, sem ordenar trilhas por arquivo.
export function compileImpactSignals(snapshot, rules) {
  const paths = new Set(snapshot.files.map((f) => f.path))
  let graph
  return function* (changes) {
    const roots = new Set()
    for (const file of changes) if (paths.has(file)) roots.add(fileKey(file))
    if (!roots.size) return
    graph ??= impactGraph(snapshot, paths, rules)
    for (const { steps, uncertain } of reachable(graph, roots)) {
      const { kind, label, ruleId } = steps.at(-1)
      if (kind === 'rule' || kind === 'event' || kind === 'table' || kind === 'route')
        yield { kind, label, ruleId, uncertain }
    }
  }
}
