import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { catalog, format, isSha, supported, validFact } from '../lib/impact.mjs'

const maxLine = 4096

// Reconheça regex em posição de expressão, sem consumir o divisor em "a / b".
// Uma aspa numa classe de caracteres não abre uma string nas linhas seguintes.
function regexEnd(source, slash) {
  let prev = slash - 1
  while (prev >= 0 && /\s/.test(source[prev])) prev--
  if (
    prev >= 0 &&
    !'=(:,;[!&|?{>'.includes(source[prev]) &&
    !/\breturn$/.test(source.slice(Math.max(0, prev - 6), prev + 1))
  )
    return slash
  let inClass = false
  const limit = Math.min(source.length, slash + maxLine)
  for (let i = slash + 1; i < limit && source[i] !== '\n'; i++) {
    if (source[i] === '\\') {
      if (source[i + 1] === '\n') break
      i++
    } else if (source[i] === '[') inClass = true
    else if (source[i] === ']') inClass = false
    else if (source[i] === '/' && !inClass) return i + 1
  }
  return slash
}

// Os blobs aceitos não contêm NUL. Cada literal vira um marcador local
// \0n\0 para que os padrões de chamadas nunca examinem seu conteúdo.
// Os saltos de linha mantêm a proveniência, inclusive no fim de blocos.
function maskSource(source, language) {
  const python = language === 'py'
  const sql = language === 'sql'
  const rust = language === 'rs'
  const go = language === 'go'
  const javascript = !python && !sql && !rust && !go
  const values = [],
    parts = []
  let start = 0
  for (let i = 0; i < source.length;) {
    const char = source[i]
    let end,
      comment = false,
      raw = false,
      width = 1
    if (python ? char === '#' : source.startsWith(sql ? '--' : '//', i)) {
      parts.push(source.slice(start, i), ' ')
      const newline = source.indexOf('\n', i)
      i = start = newline < 0 ? source.length : newline
      continue
    }
    if (!python && source.startsWith('/*', i)) {
      end = '*/'
      comment = true
      width = 2
    } else if (javascript && char === '/') {
      const next = regexEnd(source, i)
      if (next === i) i++
      else {
        parts.push(source.slice(start, i), ' ')
        start = i = next
      }
      continue
    } else if (rust && char === 'r' && /^r#*"/.test(source.slice(i, i + 257))) {
      // Rust admite até 255 marcas # de cada lado de um literal bruto.
      const quote = source.indexOf('"', i + 1)
      end = '"' + source.slice(i + 1, quote)
      width = quote - i + 1
      raw = true
    } else if (char === '"' || char === "'" || (!python && char === '`')) {
      if (rust && char === "'" && /[a-zA-Z_]/.test(source[i + 1]) && source[i + 2] !== "'") {
        i++
        continue
      }
      width = python && source.startsWith(char.repeat(3), i) ? 3 : 1
      end = char.repeat(width)
      raw = go && char === '`'
    } else {
      i++
      continue
    }
    parts.push(source.slice(start, i))
    i += width
    const content = i
    while (i < source.length) {
      if (sql && source.startsWith("''", i) && end === "'") i += 2
      else if (source.startsWith(end, i)) break
      else if (!comment && !raw && source[i] === '\\') i += 2
      else if (source[i] === '\n' && !comment && !sql && !rust && end.length === 1 && end !== '`') break
      else i++
    }
    const value = source.slice(content, i)
    const closed = source.startsWith(end, i)
    if (closed) i += end.length
    if (comment) parts.push(' ')
    else if (sql) parts.push(char !== "'" && /^\w+$/.test(value) ? value : ' ')
    else {
      parts.push('\0' + values.length + '\0')
      values.push(closed ? value : '')
    }
    parts.push(value.replace(/[^\n]/g, ''))
    start = i
  }
  parts.push(source.slice(start))
  return { code: parts.join(''), values }
}

const sqlStart =
  /^\s*(?:SELECT|WITH|INSERT\s+INTO|UPDATE|(?:CREATE|ALTER|DROP)\s+TABLE|DELETE\s+FROM)\b|\(\s*SELECT\b/i
function tables(source, start, add) {
  const { code } = maskSource(source, 'sql')
  const original = source.split(/\r?\n/)
  for (const [offset, line] of code.split(/\r?\n/).entries()) {
    if (original[offset].length > maxLine) continue
    for (const match of line.matchAll(
      /\b(?:(?:CREATE|DROP|ALTER)\s+TABLE|INSERT\s+INTO|UPDATE|FROM|JOIN)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?!(?:SET|OF|ON|OR|LATERAL)\b)([A-Za-z_]\w*(?:\.\w+)?|\$\{)/gi,
    )) {
      if (match[1] === '$' + '{') add('dynamic', 'table', start + offset)
      else add('table', match[1].toLowerCase(), start + offset)
    }
  }
}

export function extractFacts(path, source) {
  const facts = []
  const language = path.split('.').at(-1).toLowerCase()
  const addFact = (kind, name, line) => {
    const fact = [kind, name, line]
    if (validFact(fact)) facts.push(fact)
  }
  if (language === 'sql') {
    tables(source, 1, addFact)
    return facts
  }
  const { code, values } = maskSource(source, language)
  const original = source.split(/\r?\n/)
  let testFound = false
  for (const [i, raw] of code.split(/\r?\n/).entries()) {
    const text = raw.trim()
    if (!text || original[i].length > maxLine || text.length > maxLine) continue
    const add = (kind, value) => addFact(kind, value, i + 1)
    if (!testFound && /^(?:(?:it|test)\s*\(|(?:async )?def test_|func Test\w*\s*\(|#\[test\])/.test(text)) {
      add('test', 'case')
      testFound = true
    }
    const declaration = text.match(
      /^(?:(?:export|default|async|pub|public|abstract)\s+)*(?:function\*?|class|interface|type|const|let|var|def|func|fn|struct|enum)\s+([\w$]+)/,
    )
    if (declaration) add('symbol', declaration[1])
    if (language === 'py') {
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
      const name = text.match(/^(?:(?:import|export)\s+(?:[^\0()]*?\s+from\s*)?|}\s*from\s*)\0(\d+)\0/)
      if (name) add('import', values[name[1]])
      if (language === 'rs') {
        const mod = text.match(/^(?:pub\s+)?mod\s+(\w+)\s*;/)
        if (mod) add('import', './' + mod[1] + '.rs')
      }
    }
    for (const match of text.matchAll(
      /\b(import|require|fetch|emit|publish|on|subscribe|listen|HandleFunc|get|post|put|patch|delete|route)\s*\(\s*(?:\0(\d+)\0\s*(?=[,)]))?/g,
    )) {
      const op = match[1]
      const literal = values[match[2]]
      const value = literal && !literal.includes('$' + '{') ? literal : undefined
      if (op === 'import' || op === 'require') {
        if (value) add(op === 'import' ? 'lazy' : 'import', value)
        else add('dynamic', 'import')
      } else if (['emit', 'publish', 'on', 'subscribe', 'listen'].includes(op)) {
        if (value) add(['emit', 'publish'].includes(op) ? 'emit' : 'listen', value)
        else if (op !== 'listen') add('dynamic', 'event')
      } else if (value?.startsWith('/')) add(op === 'fetch' ? 'request' : 'route', value)
      else if (op === 'fetch' || op === 'route' || op === 'HandleFunc') add('dynamic', 'route')
    }
    for (const literal of text.matchAll(/\0(\d+)\0/g)) {
      const value = values[literal[1]]
      if (sqlStart.test(value)) tables(value, i + 1, addFact)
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
