import { readFileSync } from 'node:fs'
import pkg from '../package.json' with { type: 'json' }
import { Problem, requireThat as check } from '../platform/common.mjs'

export async function readBody(res, max) {
  const chunks = []
  let length = 0
  for await (const chunk of res.body) {
    length += chunk.length
    if (length > max) throw new Error('Resposta grande demais.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// O fragmento #planos fica no navegador. Confira o HTML e o módulo que roteia a volta.
export async function checkDeployment(origin, get, revision = undefined) {
  const failures = await auditDeployment(origin, get, revision)
  if (failures.length)
    throw new Problem(
      409,
      'Confira o HTTPS, o estado e a versão da aplicação em ' + failures.join(', ') + '.',
    )
}
export async function auditDeployment(origin, get, revision) {
  const failures = []
  if (revision !== undefined) check(/^[a-f0-9]{40}$/.test(revision), 'Informe o SHA completo da revisão.')
  for (const [path, file, types] of [
    ['/healthz', null, ['application/json']],
    ['/', 'client/index.html', ['text/html']],
    ['/console.mjs', 'client/console.mjs', ['text/javascript', 'application/javascript']],
    ...(revision
      ? [
          ['/console.css', 'client/console.css', ['text/css']],
          ['/theme.css', 'client/theme.css', ['text/css']],
          ['/results.mjs', 'client/results.mjs', ['text/javascript', 'application/javascript']],
          ['/lib/discovery.mjs', 'lib/discovery.mjs', ['text/javascript', 'application/javascript']],
          ['/lib/profiles.mjs', 'lib/profiles.mjs', ['text/javascript', 'application/javascript']],
          ['/lib/events.mjs', 'lib/events.mjs', ['text/javascript', 'application/javascript']],
          ['/lib/incidents.mjs', 'lib/incidents.mjs', ['text/javascript', 'application/javascript']],
          ['/lib/measurement.mjs', 'lib/measurement.mjs', ['text/javascript', 'application/javascript']],
          ['/lib/matrix.mjs', 'lib/matrix.mjs', ['text/javascript', 'application/javascript']],
          ['/lib/sequences.mjs', 'lib/sequences.mjs', ['text/javascript', 'application/javascript']],
          ['/lib/agent.mjs', 'lib/agent.mjs', ['text/javascript', 'application/javascript']],
          ['/lab', 'web/index.html', ['text/html']],
          ['/app.mjs', 'web/app.mjs', ['text/javascript', 'application/javascript']],
          ['/style.css', 'web/style.css', ['text/css']],
          ['/demo.json', 'web/demo.json', ['application/json']],
          ...['inter-latin-400-normal', 'inter-latin-700-normal', 'dm-mono-latin-400-normal'].map((name) => [
            '/fonts/' + name + '.woff2',
            'client/fonts/' + name + '.woff2',
            ['font/woff2'],
          ]),
        ]
      : []),
  ]) {
    const expected = file && readFileSync(new URL('../' + file, import.meta.url))
    const max = expected?.length ?? 1024
    const error = 'Confira o HTTPS, o estado e a versão da aplicação em ' + path + '.'
    try {
      const res = await get(origin + path, {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(10000),
      })
      const mime = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (res.status !== 200 || !types.includes(mime)) {
        await res.body?.cancel()
        throw new Problem(409, error)
      }
      const body = await readBody(res, max)
      if (expected) check(expected.equals(body), error, 409)
      else {
        const health = JSON.parse(body)
        check(health.ok === true, error, 409)
        if (revision) check(health.version === pkg.version && health.revision === revision, error, 409)
      }
    } catch {
      // Nunca reproduzir a resposta do servidor nem detalhes privados da conexão.
      failures.push(path)
      if (!revision) break
    }
  }
  return failures
}
