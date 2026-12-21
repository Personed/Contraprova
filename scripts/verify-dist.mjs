import { execFileSync, execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { distributions } from './dist.mjs'
import { rule } from '../test/helpers.mjs'

export function installPackages(dir) {
  const bundles = distributions(dir)
  const paths = {}
  for (const [role, { file, version, revision, sha256 }] of Object.entries(bundles)) {
    const cwd = (paths[role] = join(dir, role))
    execFileSync('unzip', ['-q', file, '-d', cwd])
    const read = (id) => JSON.parse(readFileSync(join(cwd, id)))
    assert.deepEqual(read('counter-build.json'), { role, version, revision })
    assert.equal(read('package.json').version, version)
    for (const item of [
      '.env',
      '.env.worker',
      '.git',
      'test',
      'node_modules',
      ...(role === 'web' ? ['worker.mjs', 'lib/runner.mjs'] : ['server.js', 'platform/store.mjs']),
    ])
      assert.equal(existsSync(join(cwd, item)), false, item)
    if (role === 'web') {
      const check = () =>
        execFileSync(
          process.execPath,
          ['--input-type=module', '-e', "import {makeServer} from './server.js'; makeServer()"],
          { cwd, env: { CP_REVISION: (revision[0] === 'f' ? '0' : 'f') + revision.slice(1) }, stdio: 'pipe' },
        )
      paths.rejectMismatch = check
    }
    console.log(role, version, revision, sha256)
  }
  execFileSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: paths.web, stdio: 'inherit' },
  )
  assert.throws(paths.rejectMismatch, /incompatível com o pacote web/)
  return paths
}

export async function checkWorker(cwd, root, headers, cleanEnv) {
  const call = async (endpoint, data) => {
    const r = await fetch(root + '/api/' + endpoint, {
      headers,
      method: data ? 'POST' : 'GET',
      body: JSON.stringify(data),
    })
    assert.equal(r.status, 200, endpoint)
    return r.json()
  }
  const start = performance.now()
  const { id: project } = await call('project', { name: 'Ensaio do pacote' })
  const { id: ruleId } = await call('rule', { project, ...rule })
  await call('decide', { project, ruleId, status: 'approved' })
  const { key } = await call('key', { project })
  const repo = join(cwd, 'demo-git')
  const env = {
    ...cleanEnv,
    CP_URL: root,
    CP_PROJECT: project,
    CP_KEY: key,
    CP_MODE: 'local-trusted',
    CP_REPO: repo,
    CP_ADAPTER: join(cwd, 'example/adapter.mjs'),
    CP_REPEAT: '2',
  }
  const run = (...args) => promisify(execFile)(process.execPath, args, { cwd, env, timeout: 60000 })
  await run('scripts/demo-repo.mjs')
  const sha = (name) => execFileSync('git', ['rev-parse', name], { cwd: repo, encoding: 'utf8' }).trim()
  await run('worker.mjs', '--check')
  await call('job', {
    project,
    base: sha('main'),
    heads: ['stream', 'router'].map((agent) => ({ agent, sha: sha(agent) })),
  })
  await run('worker.mjs', '--once')
  const state = await call('state?p=' + project)
  assert.equal(state.runs.length, 1)
  assert.equal(state.runs[0].summary.passed, 4)
  assert.equal(state.usage, 1)
  console.log('Primeira prova 4/4 no pacote em ms', Math.round(performance.now() - start))
}
