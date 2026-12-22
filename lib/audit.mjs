import { configFile, contextFor, testFile } from './audit-context.mjs'

const assertion =
  /\b(assert(?:\.[\w]+|[A-Z]\w*|_(?:eq|ne))?!?|expect(?:Async)?|should|verify|require\.\w+)\s*(?:\(|\s)|\bto(?:Equal|Be|Have|Match|Throw)\w*\(/
const disabled =
  /\b(?:it|test|describe|suite)\.(?:skip|only|todo|fixme)\b|\b(?:xit|xtest|xdescribe|pytest\.mark\.(?:skip|xfail))\b|@(?:Disabled|Ignore)\b/
const diluted = /\.(?:toBeDefined|toBeTruthy|not\.toBeNull)\(|expect\.any(?:thing)?\(/
const vacuous = /\bassert(?:\.ok)?\(\s*true\s*\)|\bexpect\(\s*(true|false|\d+)\s*\)\.toBe\(\s*\1\s*\)/
const mock = /\b(?:vi|jest)\.(?:mock|spyOn)\(|\.mock(?:ReturnValue|ResolvedValue|Implementation)\(/
const control =
  /continue-on-error:\s*true|\|\|\s*(?:true|exit\s+0)\b|--passWithNoTests|--test-ignore|--no-tests|--updateSnapshot/
const bypass = (s) =>
  control.test(s) ||
  s
    .split(/&&|[;|]/)
    .some(
      (command) =>
        /--ignore-scripts\b/.test(command) && !/\b(?:npm|pnpm|yarn)\s+(?:ci|i|install|add)\b/.test(command),
    )
const loop = /\bfor\s*\(|\.forEach\s*\(|\b(?:it|test|describe)\.each\s*[(`]/
const subject = (s) => s.match(/\bexpect\(\s*([\w$.]+)\s*[,)]/)?.[1]

// Uma proposta de código não pode editar verificações, mesmo num arquivo de aplicação.
export const touchesVerification = (text) =>
  assertion.test(text) || disabled.test(text) || bypass(text) || mock.test(text) || diluted.test(text)

export function parseDiff(diff) {
  const changes = []
  for (const segment of diff.replaceAll('\r\n', '\n').split(/^diff --git /m)) {
    if (!segment.trim()) continue
    const pos = segment.search(/^@@ /m)
    const header = pos < 0 ? segment : segment.slice(0, pos)
    const target =
      header.match(/^\+\+\+ b\/(.+)$/m)?.[1] ||
      header.match(/^--- a\/(.+)$/m)?.[1] ||
      header.split('\n')[0].split(' b/').at(-1)
    changes.push({
      filename: target?.trim().slice(0, 240) || 'diff',
      patch: pos >= 0 ? segment.slice(pos) : (segment.match(/^[+-](?![-+]{2} )[\s\S]*/m)?.[0] ?? null),
      status: /^(?:deleted file mode |\+\+\+ \/dev\/null$)/m.test(header)
        ? 'removed'
        : /^(?:new file mode |--- \/dev\/null$)/m.test(header)
          ? 'added'
          : 'modified',
    })
  }
  return changes
}

// Em testes JS/TS, exemplos dentro de strings não são chamadas de teste.
// As aspas originais ficam disponíveis para comparar referências retiradas.
function codeOnly(text) {
  return text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/.*$|\/\*.*?\*\//g, ' ')
}

// Não compensa uma remoção usando testes alheios em outro trecho do arquivo.
// Linhas idênticas deslocadas são canceladas uma a uma, inclusive entre trechos.
function hunks(patch, stripStrings) {
  let part,
    line = 1
  const parts = [],
    byText = new Map()
  for (const row of patch.split('\n')) {
    const h = row.match(/^@@ [^ ]+ \+(\d+)/)
    if (h || !part) {
      if (h) line = Number(h[1])
      part = { line, removed: [], added: [] }
      parts.push(part)
      if (h) continue
    }
    const sign = row[0],
      text = row.slice(1).trim()
    if ((sign === '-' || sign === '+') && text && !/^(?:\/\/|#\s)/.test(text)) {
      const group = sign === '-' ? 'removed' : 'added'
      const code = stripStrings ? codeOnly(text) : text
      const item = { text, code, line, check: assertion.test(code) }
      part[group].push(item)
      if (item.check) {
        if (!byText.has(text)) byText.set(text, { removed: [], added: [] })
        byText.get(text)[group].push(item)
      }
    }
    if (sign === ' ' || sign === '+') line++
  }
  for (const { removed, added } of byText.values()) {
    for (let i = 0; i < Math.min(removed.length, added.length); i++) removed[i].moved = added[i].moved = true
  }
  return parts
}

export const auditBlocks = (a) => a.high > 0 || (a.blockingOmitted ?? a.omitted) > 0

export function audit(files, { unlisted = 0 } = {}) {
  const findings = []
  const { groups, retiredTests, archived, retiredReference, referencesFeature } = contextFor(files)
  let tests = 0,
    omitted = unlisted
  const warn = (file, level, kind, message, line = 0) =>
    findings.push({ level, kind, message, file: file.slice(0, 200), line })
  for (const { filename, patch, status } of files) {
    if (!patch) omitted++
    const isTest = testFile.test(filename)
    if (!isTest && !configFile.test(filename)) continue
    if (isTest) tests++
    if (status === 'removed') {
      if (!retiredTests.has(filename))
        warn(filename, 'high', 'deleted', 'Arquivo de teste ou de configuração removido.')
      continue
    }
    if (!patch) continue
    const parts = hunks(patch, isTest && !configFile.test(filename) && /\.[cm]?[jt]sx?$/i.test(filename))
    const check = (x) => x.check && !x.moved
    const fileReworked =
      parts.some((p) => p.added.some(check)) &&
      parts.some((p) => p.removed.some((x) => check(x) && referencesFeature(filename, x.text)))
    for (const part of parts) {
      const lost = isTest ? part.removed.filter(check) : []
      const fresh = part.added.filter(check)
      let loopLine,
        table = false,
        variables = []
      for (const { code: text, line, moved, check: isCheck } of part.added) {
        if (disabled.test(text))
          warn(filename, 'high', 'skip', 'Teste desabilitado ou execução limitada a um único grupo.', line)
        if (bypass(text))
          warn(filename, 'high', 'ci', 'Configuração pode ignorar uma falha ou substituir snapshots.', line)
        if (!isTest || moved) continue
        if (loop.test(text)) {
          loopLine = line
          const binding =
            text.match(/\bfor\s*\(\s*(?:const|let|var)\s+(.+?)\s+(?:of|in)\b/)?.[1] ??
            text.match(/\.forEach\(\s*\(?([\w$]+)/)?.[1]
          variables = binding?.match(/[\w$]+/g) || []
        }
        if (vacuous.test(text)) warn(filename, 'high', 'constant', 'A verificação sempre passa.', line)
        else if (lost.length && diluted.test(text))
          warn(
            filename,
            'review',
            'weaker',
            'Verifique se o critério ainda valida o resultado original.',
            line,
          )
        else if (isCheck && loopLine && line - loopLine <= 8) {
          const tokens = text.match(/[\w$]+/g) || []
          const fn = text.match(/\bexpect\(\s*([\w$.]+)\(/)?.[1]
          if (variables.some((v) => tokens.includes(v)) && lost.some((x) => !fn || x.text.includes(fn + '(')))
            table = true
        }
        const target = subject(text)
        const threshold = text.match(/\.toBeGreaterThanOrEqual\(\s*(-?[\d.]+)/)
        if (
          target &&
          threshold &&
          lost.some((r) => {
            const previous = r.text.match(/\.toBeGreaterThanOrEqual\(\s*(-?[\d.]+)/)
            return (
              subject(r.text) === target &&
              (previous ? Number(previous[1]) > Number(threshold[1]) : /\.to(?:Be|Equal)\(/.test(r.text))
            )
          })
        )
          warn(filename, 'review', 'threshold', 'Confira a mudança do limite ou da igualdade original.', line)
        if (mock.test(text))
          warn(filename, 'review', 'mock', 'Novo mock pode ocultar uma falha de integração.', line)
      }
      if (lost.length <= fresh.length) continue
      const count = lost.length - fresh.length
      if (table)
        warn(
          filename,
          'review',
          'parameterized',
          'Verificações agrupadas em uma iteração. Confira os casos da tabela.',
          loopLine,
        )
      else if (fileReworked && lost.every((x) => retiredReference(filename, x.text)))
        warn(
          filename,
          'review',
          'retired-reference',
          'Verificação ligada a código retirado. Confira a cobertura restante.',
          part.line,
        )
      else
        warn(filename, 'high', 'removed', 'Trecho perdeu ' + count + ' linha(s) com verificações.', part.line)
    }
  }
  for (const g of groups.values()) {
    warn(
      g.tests[0],
      'review',
      'retired',
      'Possível retirada de “' +
        g.name +
        '” com ' +
        g.modules.size +
        ' módulos, ' +
        g.tests.length +
        ' testes e ' +
        g.assets.length +
        ' recursos sem diff. Confira o escopo.',
    )
  }
  const high = findings.filter((f) => f.level === 'high').length
  // Uma lista truncada nunca pode ocultar uma decisão bloqueante.
  const visible =
    findings.length > 8
      ? findings.toSorted((a, b) => Number(b.level === 'high') - Number(a.level === 'high'))
      : findings
  return {
    files: files.length,
    tests,
    omitted,
    blockingOmitted: omitted - archived.size,
    unlisted,
    retiredTests: retiredTests.size,
    high,
    review: findings.length - high,
    total: findings.length,
    findings: visible.slice(0, 40),
  }
}
