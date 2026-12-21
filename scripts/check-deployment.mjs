import { checkDeployment } from './deployment.mjs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
try {
  const origin = process.argv[2] || process.env.APP_URL
  const url = new URL(origin)
  if (url.origin !== origin || url.protocol !== 'https:' || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
    throw Error()
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  if (git('status', '--porcelain', '--untracked-files=normal')) throw Error('Árvore local modificada.')
  const revision = git('rev-parse', 'HEAD')
  await checkDeployment(origin, fetch, revision)
  console.log('Saúde, versão, SHA e ativos públicos conferidos.', revision)
} catch (error) {
  console.error(
    error.status === 409
      ? error.message
      : 'Confira a origem HTTPS e execute em um checkout Git limpo do candidato.',
  )
  process.exitCode = 1
}
