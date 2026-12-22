// Inicia um servidor temporário com dados sintéticos, testa o primeiro acesso e encerra.
import { checkDeployment } from './deployment.mjs'
import { postgresSandbox } from '../test/postgres.mjs'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const dist = process.argv.includes('--dist')
if (dist && !process.env.CP_TEST_POSTGRES) throw Error('Defina CP_TEST_POSTGRES em um banco descartável.')
const temp = dist ? mkdtempSync(join(tmpdir(), 'counter-smoke-')) : null
if (temp) process.on('exit', () => rmSync(temp, { recursive: true, force: true }))
const tools = dist && (await import('./verify-dist.mjs'))
const packages = dist && tools.installPackages(temp)
const cfg = readFileSync(join(packages.web || '.', 'vertracloud.config'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((x) => x.split(/=(.*)/))
const env = Object.fromEntries(cfg)
assert.equal(cfg.length, Object.keys(env).length, 'Chave duplicada no arquivo de publicação')
assert.equal(env.NAME, 'counter')
assert.equal(env.START, 'npm start')
assert.equal(env.MAIN, 'server.js')
assert.equal(env.VERSION, '24')
assert.equal(env.AUTORESTART, 'true')
assert.equal(env.BUILD, 'npm ci --omit=dev --ignore-scripts --no-audit --no-fund')
const socket = createServer().listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = socket.address().port
await new Promise((resolve) => socket.close(resolve))
const root = 'http://127.0.0.1:' + port
const origin = 'https://teste.vertraweb.app'
const code = randomBytes(32).toString('hex')
const cleanEnv = Object.fromEntries(
  ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'WINDIR']
    .filter((k) => process.env[k])
    .map((k) => [k, process.env[k]]),
)
const pg = process.env.CP_TEST_POSTGRES ? await postgresSandbox() : null
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const server = spawn(process.execPath, [env.MAIN], {
  stdio: 'inherit',
  cwd: packages.web || process.cwd(),
  env: {
    ...cleanEnv,
    ...(!dist && { CP_REVISION: revision }),
    NODE_ENV: pg ? 'production' : 'development',
    PORT: port,
    CP_LOOPBACK: '1',
    APP_URL: origin,
    SETUP_CODE: code,
    ...(pg?.env ?? { DB_FILE: ':memory:' }),
  },
})
const exit = once(server, 'exit')
try {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw Error('Falha na inicialização')
    if (
      await fetch(root + '/healthz')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break
    await sleep(75)
  }
  await checkDeployment(root, fetch, revision)
  for (const path of [
    '/',
    '/lab',
    '/console.mjs',
    '/lib/discovery.mjs',
    '/lib/profiles.mjs',
    '/lib/events.mjs',
    '/lib/incidents.mjs',
    '/lib/measurement.mjs',
    '/lib/matrix.mjs',
    '/lib/sequences.mjs',
    '/demo.json',
    '/style.css',
  ])
    assert.equal((await fetch(root + path)).status, 200)
  for (const path of ['/.env', '/.env.example', '/worker.mjs', '/platform/common.mjs'])
    assert.equal((await fetch(root + path)).status, 404)
  const res = await fetch(root + '/api/signup', {
    method: 'POST',
    headers: { origin, 'x-counter': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: 'teste-smoke', password: randomBytes(16).toString('hex') }),
  })
  assert.equal(res.status, 200)
  const cookie = res.headers.get('set-cookie')
  assert.match(cookie, /^__Host-counter=.+HttpOnly.+Secure/)
  const state = await (await fetch(root + '/api/state', { headers: { cookie: cookie.split(';')[0] } })).json()
  assert.equal(state.role, 'owner')
  assert.equal(state.projects.length, 0)
  if (dist)
    await tools.checkWorker(
      packages.worker,
      root,
      { origin, cookie: cookie.split(';')[0], 'x-counter': '1', 'content-type': 'application/json' },
      cleanEnv,
    )
  console.log(
    'Servidor, conteúdo público, sessão segura e cadastro inicial verificados.',
    pg ? 'Produção com PostgreSQL e pgvector.' : 'Laboratório local com SQLite.',
  )
} finally {
  server.kill()
  await exit
  await pg?.close()
}
