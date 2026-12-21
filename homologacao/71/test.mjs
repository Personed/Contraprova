import { verifyOnce } from './verify.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { createApi } from '../../platform/api.mjs'
import { validateConfig } from '../../platform/config.mjs'
import { authenticate } from '../../platform/accounts.mjs'
import { pgOptions } from '../../platform/store.mjs'
import { prepare } from './seed.mjs'
import { registrar } from './manifest.mjs'
import { revision } from './check.mjs'
import { makeServer } from '../../server.js'
import { once } from 'node:events'
const password = randomBytes(24).toString('hex'),
  secret = randomBytes(32).toString('hex')
const origin = 'https://counter-piloto-71.onrender.com'
const env = {
  APP_URL: origin,
  NODE_ENV: 'production',
  PG_LOCAL: '1',
  DATABASE_URL: process.env.CP_TEST_POSTGRES,
  OWNER_PLAN: 'team',
  SETUP_CODE: secret,
  STRIPE_CHECKOUT_PAUSED: '1',
  OPEN_SIGNUP: '0',
}
assert.equal(new URL(env.DATABASE_URL).hostname, '127.0.0.1')
assert.equal(new URL(env.DATABASE_URL).pathname, '/counter_homologacao71_test')
assert.deepEqual(validateConfig(env), [])
const db = new Pool(pgOptions(env))
await db.query('CREATE EXTENSION IF NOT EXISTS vector')
const api = await createApi(env)
const server = makeServer({ api, revision }).listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  await prepare(api, env, secret, password)
  await prepare(api, env, secret, password)
  await verifyOnce(db, api, origin, password)
  await verifyOnce(db, api, origin, 'senha inicial já trocada')
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM pilot_verified')).rows[0].n, 1)
  const count = async (kind) =>
    +(await db.query('SELECT COUNT(*) FROM cp_items WHERE kind=$1', [kind])).rows[0].count
  for (const [kind, n] of [
    ['project', 2],
    ['space', 2],
    ['run', 1],
    ['user', 2],
    ['session', 0],
  ])
    assert.equal(await count(kind), n, kind)
  const session = await authenticate(api.store, env, 'login', {
    name: 'observador71',
    password,
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const headers = {
    cookie: '__Host-counter=' + session.cookie,
    origin,
    'x-counter': '1',
    'content-type': 'application/json',
  }
  const get = async (path) => (await fetch(base + path, { headers })).json()
  const state = await get('/api/state')
  assert.equal(state.projects.length, 1)
  assert.equal(state.projects[0].name, 'Revisão 71')
  assert.equal((await get('/api/state?p=' + state.projects[0].id)).runs.length, 1)
  assert.equal((await get('/healthz')).revision, revision)
  const signup = await fetch(base + '/api/signup', {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'guest', password }),
  })
  assert.equal(signup.status, 403)
  const post = (action, body, cookie = headers.cookie) =>
    fetch(base + '/api/' + action, {
      method: 'POST',
      headers: { ...headers, cookie },
      body: JSON.stringify(body),
    })
  const project = state.projects[0].id
  const run = (await get('/api/state?p=' + project)).runs[0].id
  const remote = (await db.query("SELECT id FROM cp_items WHERE kind='project' AND id<>$1", [project]))
    .rows[0].id
  for (let n = 1; n <= 5; n++) {
    const invitation = await post('invite', { role: 'viewer' })
    assert.equal(invitation.status, 200)
    const { code: invite } = await invitation.json()
    const reader = await post('signup', { name: 'sintetico' + n, password, invite }, '')
    assert.equal(reader.status, 200)
    const cookie = reader.headers.get('set-cookie').split(';')[0]
    const view = async (path) => fetch(base + path, { headers: { ...headers, cookie } })
    const data = await (await view('/api/state?p=' + project)).json()
    assert.equal(data.role, 'viewer')
    assert.equal(data.runs.length, 1)
    assert.equal(data.runs[0].id, run)
    assert.equal((await view('/api/run?p=' + project + '&id=' + run)).status, 200)
    assert.ok([403, 404].includes((await view('/api/state?p=' + remote)).status))
    assert.equal((await post('settings', { project, name: 'editado' }, cookie)).status, 403)
    assert.equal((await post('invite', { role: 'editor' }, cookie)).status, 403)
    assert.equal((await post('signup', { name: 'extra' + n, password, invite }, '')).status, 410)
    await post('logout', {}, cookie)
  }
  assert.equal(await count('run'), 1)
  assert.equal(await count('invite'), 0)
  console.log(
    'Cinco leitores sintéticos viram a mesma execução. Sem edição, convite próprio, reuso ou acesso ao laboratório.',
  )
  const wizard = await registrar({
    db,
    origin,
    secret,
    activate: () => assert.fail(),
  })
  let status
  const res = {
    setHeader() {},
    writeHead(n) {
      status = n
    },
    end() {},
  }
  await wizard.handle({ method: 'GET', url: '/homologacao/registrar' }, res)
  assert.equal(status, 200)
  await wizard.handle({ method: 'GET', url: '/homologacao/retorno?code=fake', headers: {} }, res)
  assert.equal(status, 403)
  console.log(
    'Inicialização idempotente, isolamento, autenticação, importação, saúde, cadastro fechado e estado do manifesto OK.',
  )
} finally {
  server.close()
  await db.end()
  await api.close()
}
