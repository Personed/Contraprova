import { prepareEditor } from './editor.mjs'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(readFileSync(join(root, 'editor/vscode/package.json'), 'utf8'))

// Lista fechada. Montar o pacote em outra árvore mantém o projeto,
// arquivos privados e dependências de desenvolvimento fora do VSIX.
export function buildEditor(output) {
  const tmp = mkdtempSync(join(tmpdir(), 'counter-vsix-'))
  try {
    const dst = join(tmp, 'extension')
    prepareEditor(dst)
    copyFileSync(join(root, 'docs/v1.4/INSPECAO.md'), join(dst, 'README.md'))
    const { version, name, publisher, displayName, description, engines } = manifest
    writeFileSync(
      join(tmp, 'extension.vsixmanifest'),
      `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="pt-BR" Id="${name}" Version="${version}" Publisher="${publisher}"/>
    <DisplayName>${displayName}</DisplayName>
    <Description xml:space="preserve">${description}</Description>
    <Categories>Testing</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${engines.vscode}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" d:Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" d:Addressable="true"/>
  </Assets>
</PackageManifest>`,
    )
    writeFileSync(
      join(tmp, '[Content_Types].xml'),
      `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json"/>
  <Default Extension="vsixmanifest" ContentType="text/xml"/>
  <Default Extension="md" ContentType="text/markdown"/>
  <Default Extension="mjs" ContentType="text/javascript"/>
  <Default Extension="cjs" ContentType="text/javascript"/>
</Types>`,
    )
    const git = (...args) =>
      execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
        cwd: tmp,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        },
      })
    git('init', '-q')
    git('add', '--force', '.')
    const tree = git('write-tree').toString().trim()
    const archive = git('archive', '--format=zip', tree)
    mkdirSync(output, { recursive: true })
    const path = resolve(output, name + '-' + version + '.vsix')
    try {
      writeFileSync(path, archive, { flag: 'wx' })
    } catch (error) {
      if (error.code === 'EEXIST') throw Error('O pacote já existe. Escolha outra pasta de saída.')
      throw error
    }
    return path
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(buildEditor(process.argv[2] ?? '.data/editor'))
