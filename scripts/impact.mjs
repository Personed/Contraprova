import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { catalog, format, isSha, supported, validFact } from '../lib/impact.mjs'

export function extractFacts(path, source) {
  const facts = []
  const python = path.endsWith('.py')
  const sql = path.endsWith('.sql')
  let block
  let testFound = false
  for (const [i, raw] of source.split(/\r?\n/).entries()) {
    const text = raw.trim()
    if (block) {
      if (text.includes(block)) block = null
      continue
    }
    if (!text || /^(?:\/\/|--|#(?!\[))/.test(text)) continue
    const start = text.match(python ? /^("""|''')/ : /^(\/\*)/)
    if (start) {
      const end = python ? start[1] : '*/'
      if (!text.slice(start[1].length).includes(end)) block = end
      continue
    }
    if (text.length > 4096) continue
    const add = (kind, value) => {
      const fact = [kind, value, i + 1]
      if (validFact(fact)) facts.push(fact)
    }
    if (!sql) {
      if (!testFound && /^(?:(?:it|test)\s*\(|(?:async )?def test_|func Test\w*\s*\(|#\[test\])/.test(text)) {
        add('test', 'case')
        testFound = true
      }
      const declaration = text.match(
        /^(?:(?:export|default|async|pub|public|abstract)\s+)*(?:function\*?|class|interface|type|const|let|var|def|func|fn|struct|enum)\s+([\w$]+)/,
      )
      if (declaration) add('symbol', declaration[1])
      if (python) {
        const name = text.match(/^(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/)
        if (name) {
          const module = name[1] || name[2]
          const dots = module.match(/^\.+/)?.[0].length || 0
          add(
            'import',
            dots
              ? (dots === 1 ? './' : '../'.repeat(dots - 1)) + module.slice(dots).replaceAll('.', '/')
              : module,
          )
        }
      } else {
        const name = text.match(
          /^(?:(?:import|export)\s+(?:[^'"()]*?\s+from\s*)?|}\s*from\s*)['"]([^'"]+)['"]/,
        )
        if (name) add('import', name[1])
        if (path.endsWith('.rs')) {
          const mod = text.match(/^(?:pub\s+)?mod\s+(\w+)\s*;/)
          if (mod) add('import', './' + mod[1] + '.rs')
        }
      }
      for (const match of text.matchAll(
        /\b(import|require|fetch|emit|publish|on|subscribe|listen|HandleFunc|get|post|put|patch|delete|route)\s*\(\s*/g,
      )) {
        const op = match[1]
        const literal = /^(?:'([^']+)'|"([^"]+)")\s*(?=[,)])/.exec(text.slice(match.index + match[0].length))
        const value = literal?.[1] || literal?.[2]
        if (op === 'import' || op === 'require') {
          if (value) add(op === 'import' ? 'lazy' : 'import', value)
          else add('dynamic', 'import')
        } else if (['emit', 'publish', 'on', 'subscribe', 'listen'].includes(op)) {
          if (value) add(['emit', 'publish'].includes(op) ? 'emit' : 'listen', value)
          else if (op !== 'listen') add('dynamic', 'event')
        } else if (value?.startsWith('/')) add(op === 'fetch' ? 'request' : 'route', value)
        else if (op === 'fetch' || op === 'route' || op === 'HandleFunc') add('dynamic', 'route')
      }
    }
    if (
      sql ||
      /\b(?:SELECT|INSERT\s+INTO|UPDATE|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE|DELETE\s+FROM)\b/i.test(
        text,
      )
    ) {
      for (const match of text.matchAll(
        /\b(?:(?:CREATE|DROP|ALTER)\s+TABLE|INSERT\s+INTO|UPDATE|FROM|JOIN)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?["\x60]?([A-Za-z_]\w*(?:\.\w+)?|\$\{)/gi,
      )) {
        if (match[1] === '$' + '{') add('dynamic', 'table')
        else add('table', match[1].toLowerCase())
      }
    }
  }
  return facts
}

export function collectImpact(repo, revision, base = null) {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
  }
  for (const name of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    delete env[name]
  const run = (...args) =>
    execFileSync('git', args, {
      cwd: repo,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
    })
  const sha = revision ?? run('rev-parse', 'HEAD').toString().trim()
  if (!isSha(sha) || (base !== null && (!isSha(base) || base === sha)))
    throw Error('Informe SHAs completos e distintos.')
  function tree(commit) {
    if (run('cat-file', '-t', commit).toString().trim() !== 'commit') throw Error('Use um commit Git.')
    const files = new Map()
    let bytes = 0
    for (const item of run('ls-tree', '-rlz', '--full-tree', commit).toString().split('\0')) {
      const match = /^100(?:644|755) blob ([0-9a-f]+)\s+(\d+)\t(.+)$/.exec(item)
      if (!match || !supported(match[3])) continue
      const [, blob, size, path] = match
      bytes += Number(size)
      if (files.size >= 500 || Number(size) > 262144 || bytes > 8388608)
        throw Error('A revisão excede 500 arquivos, 256 KiB por arquivo ou 8 MiB.')
      files.set(path, { path, blob })
    }
    return files
  }
  const current = tree(sha),
    previous = base ? tree(base) : new Map()
  const files = []
  let count = 0
  for (const { path, blob } of current.values()) {
    if (previous.get(path)?.blob === blob) continue
    const data = run('cat-file', 'blob', blob)
    if (data.includes(0)) throw Error('Arquivo binário com extensão de código.')
    const facts = extractFacts(path, data.toString())
    if ((count += facts.length) > 5000) throw Error('O índice excede 5.000 referências.')
    files.push({ path, blob, facts })
  }
  const removed = [...previous.keys()].filter((path) => !current.has(path)).sort()
  const index = { format, sha, base, files, removed, catalog: catalog([...current.values()]) }
  if (Buffer.byteLength(JSON.stringify(index)) > 340000) throw Error('O índice excede 340.000 bytes.')
  return index
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: { repo: { type: 'string', default: '.' }, sha: { type: 'string' }, base: { type: 'string' } },
    })
    console.log(JSON.stringify(collectImpact(values.repo, values.sha, values.base)))
  } catch (error) {
    console.error(
      error.code || error.status !== undefined
        ? 'Não foi possível ler os commits locais. Confira o clone e os SHAs.'
        : error.message,
    )
    process.exitCode = 1
  }
}
