import pkg from './package.json' with { type: 'json' }
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { timingSafeEqual } from 'node:crypto'
import { validateConfig } from './platform/config.mjs'
import { createApi } from './platform/api.mjs'
import { Problem } from './platform/common.mjs'
import { projectRequest } from './platform/mcp.mjs'
import { dispatch, versions } from './lib/agent.mjs'
const load = (path) => readFileSync(new URL(path, import.meta.url))
const manifest = new URL('./counter-build.json', import.meta.url)
function buildRevision() {
  if (!existsSync(manifest)) return process.env.CP_REVISION
  const { version, revision, role } = JSON.parse(readFileSync(manifest, 'utf8'))
  if (
    version !== pkg.version ||
    role !== 'web' ||
    !/^[0-9a-f]{40}$/.test(revision) ||
    (process.env.CP_REVISION && process.env.CP_REVISION !== revision)
  )
    throw Error('Revisão ou versão incompatível com o pacote web.')
  return revision
}
const examples = JSON.parse(load('./web/demo.json'))
const fonts = ['inter-latin-400-normal', 'inter-latin-700-normal', 'dm-mono-latin-400-normal']
const pages = new Map([
  ...fonts.map((name) => [
    '/fonts/' + name + '.woff2',
    ['font/woff2', load('./client/fonts/' + name + '.woff2')],
  ]),
  ['/theme.css', ['text/css', load('./client/theme.css')]],
  ['/results.mjs', ['text/javascript', load('./client/results.mjs')]],
  ['/', ['text/html', load('./client/index.html')]],
  ['/console.css', ['text/css', load('./client/console.css')]],
  ['/console.mjs', ['text/javascript', load('./client/console.mjs')]],
  ['/lab', ['text/html', load('./web/index.html')]],
  ['/app.mjs', ['text/javascript', load('./web/app.mjs')]],
  ['/lib/discovery.mjs', ['text/javascript', load('./lib/discovery.mjs')]],
  ['/lib/profiles.mjs', ['text/javascript', load('./lib/profiles.mjs')]],
  ['/lib/events.mjs', ['text/javascript', load('./lib/events.mjs')]],
  ['/lib/incidents.mjs', ['text/javascript', load('./lib/incidents.mjs')]],
  ['/lib/measurement.mjs', ['text/javascript', load('./lib/measurement.mjs')]],
  ['/lib/matrix.mjs', ['text/javascript', load('./lib/matrix.mjs')]],
  ['/lib/sequences.mjs', ['text/javascript', load('./lib/sequences.mjs')]],
  ['/lib/agent.mjs', ['text/javascript', load('./lib/agent.mjs')]],
  ['/style.css', ['text/css', load('./web/style.css')]],
  ['/demo.json', ['application/json', load('./web/demo.json')]],
])
export function makeServer({
  api,
  revision = buildRevision(),
  token = process.env.MCP_TOKEN,
  origin = process.env.MCP_ORIGIN,
} = {}) {
  const active = Boolean(token && token.length >= 32)
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    )
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const send = (status, obj = '') => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(obj === '' ? '' : JSON.stringify(obj))
    }
    const path = req.url.split('?')[0]
    if (api && path.startsWith('/api/')) {
      try {
        return send(200, await api.handle(req, res, new URL(req.url, 'http://localhost')))
      } catch (e) {
        if (e instanceof Problem) return send(e.status, { error: e.message })
        const route = path.startsWith('/api/hooks/incidents/') ? '/api/hooks/incidents' : path.slice(0, 65)
        console.error('Falha na API', route, e.name, e.code || '')
        return send(500, {
          error: 'A operação não foi concluída. Confira a configuração e os logs do servidor.',
        })
      }
    }
    if (['GET', 'HEAD'].includes(req.method)) {
      if (pages.has(path)) {
        const [type, body] = pages.get(path)
        res.writeHead(200, {
          'Content-Type': type.startsWith('font/') ? type : type + '; charset=utf-8',
          'Content-Length': body.length,
        })
        return res.end(req.method === 'HEAD' ? undefined : body)
      }
      if (path === '/healthz') {
        try {
          if (api) await api.store.tx((db) => db.count('user', ''))
          return send(200, {
            ok: true,
            mcp: active,
            version: pkg.version,
            revision: /^[0-9a-f]{40}$/.test(revision) ? revision : null,
          })
        } catch {
          return send(503, { ok: false })
        }
      }
    }
    if (path !== '/mcp' || (!active && !api)) return send(404, { error: 'Indisponível' })
    if (req.headers.origin !== undefined && (!origin || req.headers.origin !== origin)) return send(403)
    if (req.url !== '/mcp' || ['x-workspace', 'x-project', 'x-agent'].some((k) => k in req.headers))
      return send(400)
    const auth = Buffer.from(req.headers.authorization || '')
    const want = Buffer.from('Bearer ' + token)
    const globalKey = active && auth.length === want.length && timingSafeEqual(auth, want)
    const projectKey =
      api && !globalKey && req.headers.authorization?.match(/^Bearer (cp[rm]_[A-Za-z0-9_-]{43})$/)?.[1]
    function unauthorized() {
      res.setHeader('WWW-Authenticate', 'Bearer')
      return send(401)
    }
    if (!globalKey && !projectKey) return unauthorized()
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return send(405)
    }
    if (req.headers['mcp-protocol-version'] && !versions.includes(req.headers['mcp-protocol-version']))
      return send(400)
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(415)
    const limit = projectKey && projectKey.startsWith('cpm_') ? 256000 : 16384
    if (Number(req.headers['content-length']) > limit) return send(413)
    let msg
    try {
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > limit) return send(413)
        chunks.push(chunk)
      }
      msg = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } })
    }
    if (msg?.jsonrpc !== '2.0' || Array.isArray(msg)) return send(400)
    const request = typeof msg.method === 'string'
    if (!request && !Object.hasOwn(msg, 'result') && !Object.hasOwn(msg, 'error')) return send(400)
    const expectsReply = request && Object.hasOwn(msg, 'id')
    if (expectsReply && !['string', 'number'].includes(typeof msg.id)) return send(400)
    if (projectKey) {
      try {
        const reply = await projectRequest(api.store, projectKey, expectsReply ? msg : null, examples)
        if (!reply) return unauthorized()
        return expectsReply ? send(200, reply) : send(202)
      } catch {
        res.setHeader('Retry-After', '2')
        return send(503, { error: 'MCP temporariamente indisponível.' })
      }
    }
    return expectsReply ? send(200, dispatch(msg, examples)) : send(202)
  })
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const errors = validateConfig(process.env)
  if (errors.length) throw Error(errors.join(' '))
  const port = Number(process.env.PORT || 80)
  const revision = buildRevision()
  const api = await createApi(process.env)
  const server = makeServer({ api, revision }).listen(
    port,
    process.env.CP_LOOPBACK === '1' ? '127.0.0.1' : '0.0.0.0',
    () => console.log('Counter na porta ' + port + ' · ' + api.store.driver),
  )
  for (const sig of ['SIGTERM', 'SIGINT'])
    process.once(sig, () =>
      server.close(async () => {
        await api.close()
        process.exit(0)
      }),
    )
}
