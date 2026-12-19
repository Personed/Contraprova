import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createApi } from '../platform/api.mjs'
import { makeServer } from '../server.js'
export const password = 'frase-testes-muito-longa'
export async function site(t, opts = {}) {
  const env = {
    SETUP_CODE: randomBytes(20).toString('hex'),
    ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    OPEN_SIGNUP: '1',
    DB_FILE: ':memory:',
    ...opts.env,
  }
  const api = await createApi(env, { ...opts, noTimer: true })
  const server = makeServer({ api })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const root = 'http://127.0.0.1:' + server.address().port
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await api.close()
  })
  function browser() {
    const c = { workspace: '', cookie: '' }
    c.request = async (path, b, status = 200, headers = {}) => {
      const res = await fetch(root + '/api/' + path, {
        method: b ? 'POST' : 'GET',
        headers: {
          'content-type': 'application/json',
          'x-contraprova': '1',
          cookie: c.cookie,
          ...(c.workspace ? { 'x-workspace': c.workspace } : {}),
          ...headers,
        },
        body: b ? JSON.stringify(b) : undefined,
      })
      const value = await res.json()
      assert.equal(res.status, status, path + ' ' + JSON.stringify(value).slice(0, 180))
      if (res.headers.get('set-cookie')) c.cookie = res.headers.get('set-cookie').split(';')[0]
      return value
    }
    c.signup = async (name, invite) => {
      const r = await c.request('signup', { name, password, code: env.SETUP_CODE, invite })
      c.workspace = r.workspace
      return r
    }
    return c
  }
  const owner = browser()
  await owner.signup('titular')
  const p = await owner.request('project', { name: 'Dados de consumo' })
  const action = (method, b = {}, status = 200) => owner.request(method, { project: p.id, ...b }, status)
  const state = () => owner.request('state?p=' + p.id)
  return { env, api, root, browser, owner, p, action, state }
}
export const rule = {
  name: 'Consumo',
  input: { total: 1200 },
  expected: 1200,
  unit: 'tokens',
  description: 'Total final por geração',
}
export const sample = (bad = true) => ({
  format: 'contraprova/1',
  rule: rule.name,
  expected: 1200,
  unit: 'tokens',
  branches: ['stream', 'router', 'ledger'],
  rows: Array.from({ length: 8 }, (_, mask) => ({ mask, value: bad && mask === 7 ? 2500 : 1200 })),
})
export const proposeFixture = { ...rule, input_json: '{"total":1200}', fix: 'Preservar o último total.' }
