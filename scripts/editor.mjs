import { pathToFileURL } from 'node:url'
import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'

// Construção reproduzível sem empacotar o servidor, o executor ou arquivos de ambiente.
export function prepareEditor(output) {
  mkdirSync(resolve(output, '..'), { recursive: true })
  mkdirSync(output)
  mkdirSync(join(output, 'lib'))
  for (const name of ['package.json', 'extension.cjs'])
    copyFileSync(new URL('../editor/vscode/' + name, import.meta.url), join(output, name))
  for (const module of [
    'inspect-client',
    'inspection',
    'matrix',
    'sequences',
    'measurement',
    'events',
    'profiles',
  ]) {
    const file = 'lib/' + module + '.mjs'
    copyFileSync(new URL('../' + file, import.meta.url), join(output, file))
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const path = resolve(process.argv[2] || 'dist/counter-vscode')
  prepareEditor(path)
  console.log('Extensão preparada em', path)
}
