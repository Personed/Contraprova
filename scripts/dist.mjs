import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 })
const parts = {
  web: [
    'package.json',
    'package-lock.json',
    'vertracloud.config',
    'server.js',
    'client',
    'web',
    'platform',
    'lib/agent.mjs',
    'lib/discovery.mjs',
    'lib/impact.mjs',
    'lib/incidents.mjs',
    'lib/replay.mjs',
    'lib/deliveries.mjs',
    'lib/inspection.mjs',
    'lib/coverage.mjs',
    'lib/profiles.mjs',
    'lib/events.mjs',
    'lib/measurement.mjs',
    'lib/matrix.mjs',
    'lib/sequences.mjs',
    'lib/audit.mjs',
    'lib/audit-context.mjs',
    '.env.example',
    'scripts/preflight.mjs',
    'scripts/check-stripe.mjs',
    'scripts/deployment.mjs',
    'scripts/setup.mjs',
  ],
  worker: [
    'worker.mjs',
    'lib/artifacts.mjs',
    'lib/impact.mjs',
    'lib/coverage.mjs',
    'scripts/impact.mjs',
    'adapters',
    'lib/runner.mjs',
    'lib/replay.mjs',
    'lib/replay-postgres.mjs',
    'lib/deliveries.mjs',
    'lib/delivery-postgres.mjs',
    'lib/profiles.mjs',
    'lib/events.mjs',
    'lib/measurement.mjs',
    'lib/matrix.mjs',
    'lib/sequences.mjs',
    'platform/common.mjs',
    'platform/ref.mjs',
    'example/build.mjs',
    'example/adapter.mjs',
    'scripts/demo-repo.mjs',
    '.env.worker.example',
  ],
}
// Somente o commit escolhido pelo checkout. Nunca inclua .env, credenciais ou dados do diretório de trabalho.
export function distributions(output) {
  const revision = git('rev-parse', 'HEAD').toString().trim()
  const pkg = JSON.parse(git('show', revision + ':package.json'))
  const { version, engines } = pkg
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version)) throw Error('Versão inválida.')
  const worker = {
    name: 'counter-worker',
    private: true,
    type: 'module',
    version,
    engines,
    scripts: { worker: pkg.scripts.worker, 'demo:repo': pkg.scripts['demo:repo'] },
  }
  mkdirSync(output, { recursive: true })
  const archives = {}
  for (const [role, paths] of Object.entries(parts)) {
    const build = { role, version, revision }
    const name = `counter-${role}-${version}-${revision.slice(0, 12)}.zip`
    const bytes = git(
      'archive',
      '--format=zip',
      '-9',
      '--add-virtual-file=counter-build.json:' + JSON.stringify(build),
      ...(role === 'worker' ? ['--add-virtual-file=package.json:' + JSON.stringify(worker)] : []),
      revision,
      '--',
      ...paths,
    )
    const file = join(output, name)
    writeFileSync(file, bytes)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    archives[role] = { ...build, sha256, file }
  }
  return archives
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const { sha256, file } of Object.values(distributions(resolve(process.argv[2] || 'dist'))))
    console.log(sha256, ' ', file)
}
