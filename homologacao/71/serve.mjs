import { trial } from './trial.mjs'
import { verifyOnce } from './verify.mjs'
import { randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { makeServer } from '../../server.js'
import { createApi } from '../../platform/api.mjs'
import { validateConfig } from '../../platform/config.mjs'
import { pgOptions } from '../../platform/store.mjs'
import { revision } from './check.mjs'
import { diagnoseLab } from './seed.mjs'
import { registrar } from './manifest.mjs'

const {
  RENDER_EXTERNAL_URL: origin,
  PILOT_SEAL: secret,
  PILOT_PASSWORD: password,
  PILOT_DB,
  PORT,
} = process.env
const safe = (e) => String(e?.code || '').match(/^[A-Z0-9_]{1,42}$/)?.[0] || e?.status || 'falha'

async function start() {
  const url = new URL(PILOT_DB)
  if (
    !/^https:\/\/counter-piloto-71(?:-[a-z0-9-]+)?\.onrender\.com$/.test(origin) ||
    !/^dpg-[a-z0-9-]+(?:\.virginia-postgres\.render\.com)?$/.test(url.hostname) ||
    !/^\/counter_piloto_71(?:_[a-z0-9]+)?$/.test(url.pathname) ||
    !Number(PORT) ||
    !(secret?.length >= 32) ||
    !(password?.length >= 24)
  )
    throw Error('Ambiente inválido')
  // O nome externo tem certificado TLS válido para o cliente PostgreSQL do candidato.
  if (!url.hostname.includes('.')) url.hostname += '.virginia-postgres.render.com'
  const env = {
    NODE_ENV: 'production',
    APP_URL: origin,
    PORT,
    DATABASE_URL: url.href,
    SETUP_CODE: randomBytes(32).toString('hex'),
    OWNER_PLAN: 'team',
    OPEN_SIGNUP: '0',
    STRIPE_CHECKOUT_PAUSED: '1',
  }
  const db = new Pool({ ...pgOptions(env), max: 2 })
  db.on('error', (e) => console.warn('PostgreSQL', safe(e)))
  // A fase de cadastro terminou. O serviço reinicia apenas com o App já emitido.
  const { current } = await registrar({ db, origin, secret })
  if (!current.GITHUB_APP_ID || current.GITHUB_APP_SLUG !== 'counter-piloto-71-personed')
    throw Error('Cadastro ausente')
  const settings = { ...env, ...current }
  if (validateConfig(settings).length) throw Error('Configuração inválida')
  const api = await createApi(settings)
  await verifyOnce(db, api, origin, password)
  const server = makeServer({ api, revision, token: '', origin: '' })
  server.listen(+PORT, '0.0.0.0', () =>
    console.log('Homologação 71 pronta. Convites ativos, cobrança desligada.'),
  )
  diagnoseLab(api).catch((e) => console.warn('Diagnóstico do App pendente', safe(e)))
  trial(api, settings, secret, db).catch(() => console.warn('Ensaio dinâmico não iniciado.'))
  process.once('SIGTERM', () => {
    server.close(async () => {
      await api.close()
      await db.end()
    })
  })
}
start().catch((e) => {
  console.error(
    'Homologação 71 indisponível',
    safe(e),
    e.stack
      ?.split('\n')
      .find((s) => /^\s+at .*\.m?js:\d+:\d+/.test(s))
      ?.trim()
      .slice(-90),
  )
  process.exit(1)
})
