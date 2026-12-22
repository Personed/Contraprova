import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'

// Construção reproduzível sem empacotar o servidor, o executor ou arquivos de ambiente.
const output = resolve(process.argv[2] || 'dist/counter-vscode')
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
console.log('Extensão preparada em', output)
