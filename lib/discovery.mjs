// Inspeção local e somente leitura. Nunca importar um módulo da pasta selecionada.
const manifests = new Map([
  ['package.json', 'node'],
  ['pyproject.toml', 'python'],
  ['pytest.ini', 'python'],
  ['requirements.txt', 'python'],
  ['go.mod', 'go'],
  ['Cargo.toml', 'rust'],
])
export const runtimeLabels = { node: 'Node.js', python: 'Python', go: 'Go', rust: 'Rust' }
const ignored = /^(?:node_modules|vendor|dist|build|coverage|target|venv|__pycache__|out|generated)$/i
const excluded = /^(?:pom\.xml|build\.gradle(?:\.kts)?|Gemfile|composer\.json|mix\.exs|Package\.swift)$/
const nameOf = (path) => path.split('/').at(-1)
const parent = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
const validPath = (path) =>
  typeof path === 'string' &&
  path.length <= 240 &&
  path
    .split('/')
    .every(
      (part) =>
        /^[\p{L}\p{N}_@+-][\p{L}\p{N}_@+.() -]{0,99}$/u.test(part) &&
        !ignored.test(part) &&
        !/(?:^|[._-])(?:secret[s]?|credentials?|passwords?|private[-_]?key|tokens?)(?:[._-]|$)/i.test(part),
    )
function testLanguage(path, byNameOnly = false) {
  const file = nameOf(path)
  const inTests = !byNameOnly && /(^|\/)(?:tests?|__tests__|spec)\//i.test(path)
  if (/_test\.go$/.test(file)) return 'go'
  if (/\.rs$/.test(file) && (inTests || /(?:^tests|_test)\.rs$/.test(file))) return 'rust'
  if (
    /\.py$/.test(file) &&
    (inTests || /^test_|_test\.py$/.test(file)) &&
    file !== '__init__.py' &&
    file !== 'conftest.py'
  )
    return 'python'
  if (/\.[cm]?[jt]sx?$/i.test(file) && (inTests || /(?:^|\.)(?:test|spec)\./i.test(file))) return 'node'
}

export function validOrigin(origin) {
  if (
    !origin ||
    typeof origin !== 'object' ||
    Array.isArray(origin) ||
    Object.keys(origin).sort().join(',') !== 'kind,line,manifest,runtime,test'
  )
    return false
  const { test, manifest, runtime, kind, line } = origin
  if (
    !validPath(test) ||
    !validPath(manifest) ||
    typeof runtime !== 'string' ||
    !Object.hasOwn(runtimeLabels, runtime) ||
    manifests.get(nameOf(manifest)) !== runtime ||
    testLanguage(test) !== runtime
  )
    return false
  const folder = parent(manifest)
  return (
    (!folder || test.startsWith(folder + '/')) &&
    ['pass', 'equals', 'p95'].includes(kind) &&
    Number.isInteger(line) &&
    line >= 1 &&
    line <= 131073
  )
}

// Uma substituição só corresponde ao seu destino enquanto for rascunho.
// Depois de aprovada, ela passa a ser a regra ativa do teste.
export function discoveryTarget(rules, test, supersedes) {
  return rules.find(
    (r) =>
      r.discovery?.test === test &&
      (r.status === 'draft' ? r.supersedes === supersedes : !supersedes && r.status === 'approved'),
  )
}

function validManifest(file, body) {
  switch (file) {
    case 'package.json': {
      try {
        const obj = JSON.parse(body)
        return obj !== null && typeof obj === 'object' && !Array.isArray(obj)
      } catch {
        return false
      }
    }
    case 'go.mod':
      return /^module[ \t]+\S+/m.test(body)
    case 'Cargo.toml':
      return /^[ \t]*\[(?:package|workspace)\]/m.test(body)
    case 'pyproject.toml':
      return /^[ \t]*\[(?:project|build-system|tool\.[\w.-]+)\]/m.test(body)
    case 'pytest.ini':
      return /^[ \t]*\[pytest\]/m.test(body)
    case 'requirements.txt':
      return /^[a-zA-Z0-9][\w.-]*/m.test(body)
    default:
      return false
  }
}

// Somente asserções simples e completas. Nomes de casos, argumentos e trechos ficam na memória local.
const assertions = {
  node: /^(?:expect\(([\w.]+\([^()]*\))\)\.toBe\((true|false|-?\d+)\)|assert\.(?:strictEqual|equal)\(([\w.]+\([^()]*\)),\s*(true|false|-?\d+)\));?$/,
  python: /^assert\s+([\w.]+\([^()]*\))\s*==\s*(True|False|-?\d+)$/,
  go: /^if\s+([\w.]+\([^()]*\))\s*!=\s*(true|false|-?\d+)\s*\{\s*t\.(?:Fatal|Error)f?\([^)]*\)\s*\}$/,
  rust: /^assert_eq!\(([\w:]+\([^()]*\)),\s*(true|false|-?\d+)\);$/,
}
const limits = {
  node: /^expect\(p95Ms\)\.toBeLessThanOrEqual\((\d+)\);?$/,
  python: /^assert\s+p95_ms\s*<=\s*(\d+)$/,
  go: /^if\s+p95Ms\s*>\s*(\d+)\s*\{\s*t\.(?:Fatal|Error)f?\([^)]*\)\s*\}$/,
  rust: /^assert!\(p95_ms\s*<=\s*(\d+)\);$/,
}
const declarations = {
  node: /^(?:it|test)\s*\(/,
  python: /^(?:async )?def test_/,
  go: /^func Test\w*\s*\(/,
  rust: /^#\[test\]/,
}
const checks = {
  node: /^(?:await )?(?:expect|assert)(?:\.|\()/,
  python: /^(?:assert\s|self\.assert)/,
  go: /^t\.(?:Fatal|Error)f?\(/,
  rust: /^assert(?:_eq)?!\(/,
}
const skipped = {
  node: /^(?:(?:it|test|describe)\.(?:skip|todo)|x(?:it|test|describe))\s*\(/,
  python: /^(?:@(?:pytest\.mark\.skip(?:if)?|unittest\.skip(?:If|Unless)?)|pytest\.skip)(?:\s*\(|$)/,
  go: /^t\.Skip(?:Now|f)?\s*\(/,
  rust: /^#\[\s*ignore(?:\s*=\s*[^\]]*)?\s*\]/,
}
// Remova comentários sem cortar argumentos como "https://..." ou "#fff".
// Literais multilinha não fornecem evidência, mesmo que contenham asserções completas.
function* testLines(runtime, body) {
  const python = runtime === 'python'
  let end
  for (const [index, source] of body.split(/\r?\n/).entries()) {
    let literal = Boolean(end && end !== '*/')
    let text = ''
    for (let i = 0; i < source.length;) {
      const char = source[i]
      if (end) {
        if (source.startsWith(end, i)) {
          i += end.length
          end = null
        } else i += end !== '*/' && char === '\\' ? 2 : 1
        continue
      }
      if (python ? char === '#' : source.startsWith('//', i)) break
      if (!python && source.startsWith('/*', i)) {
        text += ' '
        end = '*/'
        i += 2
      } else if (python ? source.startsWith('"""', i) || source.startsWith("'''", i) : char === '`') {
        // Preserve o início da chamada para reconhecer também test.skip(`...`).
        literal = true
        end = python ? char.repeat(3) : char
        i += end.length
      } else if (char === '"' || char === "'") {
        const start = i++
        while (i < source.length) {
          if (source[i] === '\\') i += 2
          else if (source[i++] === char) break
        }
        text += source.slice(start, i)
      } else {
        text += char
        i++
      }
    }
    yield [index + 1, text.trim(), literal]
  }
}
function evidence(runtime, path, body) {
  const literals = new Map()
  let first = 0,
    cases = 0,
    otherChecks = false,
    conflict = false
  for (const [line, text, literal] of testLines(runtime, body)) {
    if (skipped[runtime].test(text)) return { skipped: true }
    if (declarations[runtime].test(text)) {
      first ||= line
      cases++
      continue
    }
    if (!text) continue
    if (literal || text.length > 512) {
      if (checks[runtime].test(text)) otherChecks = true
      continue
    }
    const limit = limits[runtime].exec(text)
    const eq = assertions[runtime].exec(text)
    if (!limit && !eq && !checks[runtime].test(text)) continue
    first ||= line
    if (!limit && !eq) {
      otherChecks = true
      continue
    }
    const expression = limit ? 'p95' : (eq[1] ?? eq[3])
    const raw = limit?.[1] ?? eq[2] ?? eq[4]
    const value = /^(true|false)$/i.test(raw) ? raw.toLowerCase() === 'true' : Number(raw)
    if (typeof value === 'number' && !Number.isSafeInteger(value)) conflict = true
    if (limit && (value < 1 || value > 300000)) conflict = true
    if (literals.has(expression) && literals.get(expression).value !== value) conflict = true
    literals.set(expression, { kind: limit ? 'p95' : 'equals', line, value })
  }
  // Um arquivo auxiliar dentro de tests/ pode conter asserções próprias.
  if (!first || (!cases && !testLanguage(path, true))) return null
  if (conflict) return { conflict: true }
  if (literals.size === 1 && cases <= 1 && !otherChecks) return literals.values().next().value
  if (literals.has('p95')) return { conflict: true }
  return { kind: 'pass', line: first, value: true }
}

export function explainOrigin(kind) {
  if (kind === 'p95')
    return 'O teste define o limite de p95 em ms. Confira o ambiente e os parâmetros de coleta sugeridos.'
  if (kind === 'equals')
    return 'O teste compara uma chamada com um valor literal. A sugestão exige igualdade exata.'
  return 'A sugestão considera o arquivo inteiro. Todos os testes precisam passar.'
}
function propose(test, manifest, runtime, { kind, line, value }) {
  const performance = kind === 'p95'
  const type = performance ? 'performance' : typeof value === 'boolean' ? 'boolean' : 'integer'
  const expected = performance
    ? {
        environment: { platform: '', runtime: '', machine: '' },
        warmup: 2,
        minSamples: 20,
        percentile: 95,
        budgetMs: value,
        maxSpreadPct: 20,
      }
    : value
  const budget = performance
    ? 'p95 ≤ ' + value + ' ms'
    : kind === 'pass'
      ? '0 falhas'
      : String(value) + ' · tolerância zero'
  const input = kind === 'pass' ? { test } : { test, line }
  const rule = {
    name: test.slice(-140),
    description: '',
    input,
    unit: performance ? 'ms' : 'resultado',
    contract: { version: 2, type },
    expected,
  }
  return { origin: { test, manifest, runtime, kind, line }, budget, reason: explainOrigin(kind), rule }
}

function selectFiles(files) {
  const chosen = new Map()
  let root,
    bytes = 0
  for (const file of files) {
    const raw = file.webkitRelativePath
    if (!raw || !raw.includes('/')) throw Error('Selecione uma pasta com os caminhos relativos dos testes.')
    const [base, ...parts] = raw.split('/')
    root ??= base
    if (!base || root !== base) throw Error('Escolha apenas uma pasta por vez.')
    const path = parts.join('/')
    if (!validPath(path)) continue
    const name = nameOf(path)
    if (!manifests.has(name) && !excluded.test(name) && !testLanguage(path)) continue
    if (chosen.has(path)) throw Error('Arquivo duplicado. Confira a pasta selecionada.')
    if (chosen.size >= 300 || file.size > 131072 || (bytes += file.size) > 4194304)
      throw Error(
        'A seleção excede o limite de 300 arquivos relevantes, 128 KiB por arquivo ou 4 MiB no total. Selecione um módulo menor.',
      )
    chosen.set(path, file)
  }
  return [...chosen.keys()].sort().map((path) => [path, chosen.get(path)])
}

export async function inspectFolder(files, signal) {
  const selected = selectFiles(files)
  const modules = new Map(),
    notices = [],
    suggestions = []
  const read = async (file) => {
    signal?.throwIfAborted()
    try {
      return await file.text()
    } catch {
      throw Error('Não foi possível ler a pasta. Confira o acesso e tente novamente.')
    }
  }
  for (const [path, file] of selected) {
    const name = nameOf(path),
      runtime = manifests.get(name)
    if (!runtime && !excluded.test(name)) continue
    const folder = parent(path)
    if (!modules.has(folder)) modules.set(folder, new Map())
    const sources = modules.get(folder)
    if (!runtime || !validManifest(name, await read(file))) {
      sources.set('invalid', path)
      notices.push((runtime ? 'Manifesto inválido' : 'Manifesto não reconhecido') + ' · ' + path)
    } else if (!sources.has(runtime)) sources.set(runtime, path)
  }
  for (const [path, file] of selected) {
    const runtime = testLanguage(path)
    if (!runtime) continue
    let folder = parent(path)
    while (folder && !modules.has(folder)) folder = parent(folder)
    const sources = modules.get(folder)
    if (!sources || sources.size !== 1 || !sources.has(runtime)) {
      notices.push(
        (!sources
          ? 'Sem manifesto'
          : sources.size > 1
            ? 'Conflito de manifestos'
            : 'Manifesto incompatível') +
          ' · ' +
          path,
      )
      continue
    }
    const match = evidence(runtime, path, await read(file))
    if (!match) continue
    if (match.skipped) {
      notices.push('Teste ignorado. Revise o arquivo antes de criar uma regra · ' + path)
      continue
    }
    if (match.conflict) {
      notices.push('Conflito de limites ou referências · ' + path)
      continue
    }
    suggestions.push(propose(path, sources.get(runtime), runtime, match))
  }
  if (!modules.size && !notices.length) notices.push('Nenhum manifesto reconhecido nesta pasta.')
  if (!suggestions.length && !notices.length)
    notices.push('Nenhum teste reconhecido nos módulos selecionados.')
  return { suggestions, notices }
}
