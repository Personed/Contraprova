// O GitHub entrega somente os arquivos alterados. Não inferimos a cobertura do repositório inteiro.
export const testFile =
  /(?:^|\/)(?:tests?|__tests__|spec|cypress|e2e)\/|(?:^|[._/-])(?:tests?|spec)(?:[._-]|$)|\.snap$/i
export const configFile =
  /(?:^|\/)(?:\.github\/workflows\/|package\.json$|(?:jest|vitest)\.config\.|pytest\.ini$|\.(?:counter|contraprova)\/)/
const source = /\.(?:[cm]?[jt]sx?|rs|py|java|kt|go|rb|php|swift|c|cpp|cs|vue|svelte)$/i
const generic =
  /^(?:app|apps|index|api|main|src|lib|core|common|shared|server|client|utils?|helpers?|modules?|components?|features?|public|assets|resources|vendor|static|packages?|types?|models?|runtime|tests?|spec|routes?|internal|pkg|crates|config|services?|views?|pages?|generated|data|scripts?|tools?)$/
const words = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
const scopeOf = (path) => path.match(/^(?:apps|crates|packages|services|libs)\/[^/]+\//)?.[0] ?? ''
const names = (path) => {
  const parts = path.split('/')
  const stem = words(parts.pop())[0]
  return [...new Set([stem, parts.at(-1)?.toLowerCase()])].filter(
    (name) => name && name.length >= 4 && !generic.test(name),
  )
}
const key = (path, name) => scopeOf(path) + name

function relatedTest(filename, group) {
  if (!group) return false
  if (filename.split('/').slice(0, -1).includes(group.name)) return true
  const stem = (s) => words(s.split('/').pop().split('.')[0]).join('')
  const test = stem(filename)
  return [...group.modules].some((m) => {
    const module = stem(m)
    return test === module || (module.length > group.name.length && test.startsWith(module))
  })
}

export function contextFor(files) {
  const groups = new Map(),
    retained = new Set(),
    deletedNames = new Set(),
    keptNames = new Set()
  // Uma exclusão de teste só muda de nível quando há múltiplos módulos do mesmo recurso
  // retirados no mesmo pacote. Uma edição sobrevivente com esse nome invalida a hipótese.
  for (const { filename, patch, status } of files) {
    if (!source.test(filename) || testFile.test(filename) || configFile.test(filename)) continue
    for (const name of names(filename)) {
      const k = key(filename, name)
      if (status !== 'removed') retained.add(k)
      else if (patch) {
        if (!groups.has(k)) groups.set(k, { name, modules: new Set(), tests: [], assets: [] })
        groups.get(k).modules.add(filename)
      }
    }
    for (const line of (patch || '').split('\n')) {
      const declaration = line.match(
        /^([-+])\s*(?:export\s+)?(?:const|let|var|function|class|fn|def)\s+([A-Za-z_]\w{5,})\b/,
      )
      if (declaration) (declaration[1] === '-' ? deletedNames : keptNames).add(key(filename, declaration[2]))
    }
  }
  for (const [k, g] of groups) if (g.modules.size < 2 || retained.has(k)) groups.delete(k)
  const retiredTests = new Set(),
    archived = new Set()
  for (const { filename, status, patch } of files) {
    if (status !== 'removed' || !patch || !testFile.test(filename) || configFile.test(filename)) continue
    const g = names(filename)
      .map((n) => groups.get(key(filename, n)))
      .find((g) => relatedTest(filename, g))
    if (g) {
      g.tests.push(filename)
      retiredTests.add(filename)
    }
  }
  for (const [k, g] of groups) if (!g.tests.length) groups.delete(k)
  for (const { filename, status, patch } of files) {
    if (status !== 'removed' || patch || testFile.test(filename) || configFile.test(filename)) continue
    const dir = filename.match(/(?:^|\/)(?:public|assets|resources|vendor|static)\/([^/]+)\//i)?.[1]
    const g = dir && groups.get(key(filename, dir.toLowerCase()))
    if (g) {
      g.assets.push(filename)
      archived.add(filename)
    }
  }
  // Relaciona verificações literais com a retirada de código da mesma unidade.
  const referencesFeature = (path, text) => words(text).some((n) => groups.has(key(path, n)))
  const retiredReference = (path, text) => {
    if (referencesFeature(path, text)) return true
    const id = text.match(/\.toContain\(\s*['"](\w+)['"]\s*\)/)?.[1]
    return !!id && deletedNames.has(key(path, id)) && !keptNames.has(key(path, id))
  }
  return { groups, retiredTests, archived, retiredReference, referencesFeature }
}
