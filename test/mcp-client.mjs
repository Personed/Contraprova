import assert from 'node:assert/strict'
import { once } from 'node:events'
import pkg from '../package.json' with { type: 'json' }
import { makeServer } from '../server.js'
import { createApi } from '../platform/api.mjs'
import { site } from './helpers.mjs'
import { isolatedPostgres } from './postgres.mjs'

export function client(root, key) {
  let id = 0
  const post = (msg, headers = {}, path = '/mcp') =>
    fetch(root + path, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...(key && { authorization: 'Bearer ' + key }),
        ...headers,
      },
      body: JSON.stringify(msg),
    })
  async function rpc(method, params, status = 200) {
    const n = ++id
    const response = await post({ jsonrpc: '2.0', id: n, method, params })
    assert.equal(response.status, status)
    if (status !== 200) return
    const reply = await response.json()
    assert.equal(reply.id, n)
    return reply
  }
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args })
  async function tool(name, args = {}, error) {
    const { result } = await call(name, args)
    assert.ok(result)
    assert.equal(!!result.isError, !!error, result.isError ? result.content[0].text : name)
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
    if (error) assert.equal(result.structuredContent.status, error)
    return result.structuredContent
  }
  async function init() {
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'teste', version: '1' },
    })
    assert.equal(init.result.protocolVersion, '2025-11-25')
    assert.deepEqual(init.result.serverInfo, { name: pkg.name, version: pkg.version })
    assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
    return (await rpc('tools/list')).result.tools.map((t) => t.name)
  }
  return { post, rpc, init, call, tool }
}

export async function mcpSite(t, prepare) {
  const pg = await isolatedPostgres(t)
  if (prepare) await prepare(pg.admin)
  const f = await site(t, { env: pg.env })
  const create = (agent, access = 'coordinate', project = f.p.id) =>
    f.action('mcp-token', { action: 'create', agent, access, project })
  async function listen(token = '', { offline = false } = {}) {
    const api = await createApi(f.env, { noTimer: true })
    if (offline) await api.close()
    const server = makeServer({ api, token }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      server.close()
      server.closeAllConnections()
      if (!offline) await api.close()
    })
    return 'http://127.0.0.1:' + server.address().port
  }
  return { ...pg, ...f, create, listen }
}
