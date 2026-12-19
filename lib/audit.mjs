// Heurísticas explicáveis. Apenas o conteúdo alterado do diff entra na contagem.
const testFile =
  /(?:^|\/)(?:tests?|__tests__|spec|cypress|e2e)\/|(?:^|[._-])(?:tests?|spec)(?:[._-]|$)|\.snap$/i
const assertion =
  /\b(assert(?:\.[\w]+|[A-Z]\w*)?|expect(?:Async)?|should|verify|require\.\w+)\s*(?:\(|\s)|\bto(?:Equal|Be|Have|Match|Throw)\w*\(/
const disabled =
  /\b(?:it|test|describe|suite)\.(?:skip|only|todo|fixme)\b|\b(?:xit|xtest|xdescribe|pytest\.mark\.(?:skip|xfail)|@Disabled|@Ignore)\b|@(?:Disabled|Ignore)\b/
const diluted =
  /\.(?:toBeDefined|toBeTruthy|not\.toBeNull|toBeGreaterThanOrEqual)\(|expect\.any(?:thing)?\(|assert(?:\.ok)?\(\s*true\s*\)|expect\(\s*(true|false|\d+)\s*\)\.toBe\(\s*\1\s*\)/
const mock = /\b(?:vi|jest)\.(?:mock|spyOn)\(|\.mock(?:ReturnValue|ResolvedValue|Implementation)\(/
const control =
  /ignore-scripts|continue-on-error:\s*true|\|\|\s*true|--passWithNoTests|--test-ignore|--no-tests|--updateSnapshot/
export function parseDiff(diff) {
  const changes = []
  for (const segment of diff.split(/^diff --git /m)) {
    if (!segment.trim()) continue
    const target =
      segment.match(/^\+\+\+ b\/(.+)$/m)?.[1] ||
      segment.match(/^--- a\/(.+)$/m)?.[1] ||
      segment.split('\n')[0].split(' b/').at(-1)
    changes.push({
      filename: target?.trim().slice(0, 240) || 'diff',
      patch: segment,
      status: segment.includes('deleted file mode') ? 'removed' : 'modified',
    })
  }
  return changes
}
export function audit(files) {
  const findings = []
  let tests = 0,
    omitted = 0
  for (const { filename, patch, status } of files) {
    if (!patch) omitted++
    const isTest = testFile.test(filename),
      ci = /(\.github\/workflows|package\.json|jest\.config|vitest\.config|pytest\.ini|\.contraprova\/)/.test(
        filename,
      )
    if (!isTest && !ci) continue
    if (isTest) tests++
    let line = 0,
      removed = 0,
      added = 0
    const warn = (level, kind, msg, location = line) =>
      findings.push({ level, kind, message: msg, file: filename.slice(0, 200), line: location })
    if (status === 'removed') warn('high', 'deleted', 'Arquivo de teste ou de configuração removido.', 0)
    for (const row of (patch || '').split('\n')) {
      const h = row.match(/^@@ [^ ]+ \+(\d+)/)
      if (h) {
        line = Number(h[1])
        continue
      }
      if (row.startsWith('---') || row.startsWith('+++')) continue
      if (row[0] === '-') {
        if (isTest && assertion.test(row)) removed++
        continue
      }
      if (row[0] === '+') {
        if (isTest && assertion.test(row)) added++
        if (disabled.test(row))
          warn('high', 'skip', 'Teste desabilitado ou execução limitada a um único grupo.')
        if (diluted.test(row))
          warn('review', 'weaker', 'Verifique se o critério ainda valida o resultado original.')
        if (mock.test(row)) warn('review', 'mock', 'Novo mock pode ocultar uma falha de integração.')
        if (control.test(row))
          warn('high', 'ci', 'Configuração pode ignorar uma falha ou substituir snapshots.')
      }
      if ([' ', '+'].includes(row[0])) line++
    }
    if (removed > added)
      warn('high', 'removed', 'Redução líquida de ' + (removed - added) + ' linha(s) com verificações.', 0)
  }
  return {
    files: files.length,
    tests,
    omitted,
    high: findings.filter((f) => f.level === 'high').length,
    total: findings.length,
    findings: findings.slice(0, 40),
  }
}
