import { createPrivateKey } from 'node:crypto'
import { createSecureContext } from 'node:tls'
import { plans } from './common.mjs'
import { pgOptions } from './store.mjs'

export function validateConfig(e) {
  const errors = []
  const production = e.NODE_ENV === 'production'
  const require = (ok, msg) => {
    if (!ok) errors.push(msg)
  }
  const group = (keys, msg) => {
    if (keys.some((k) => !!e[k])) require(keys.every((k) => !!e[k]), msg)
  }
  if (e.APP_URL || production) {
    try {
      const url = new URL(e.APP_URL)
      require(url.origin === e.APP_URL &&
        (['https:'].includes(url.protocol) ||
          (!production &&
            url.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(
              url.hostname,
            ))), 'APP_URL deve ser uma origem HTTPS sem caminho ou barra final. HTTP local só em desenvolvimento.')
    } catch {
      errors.push('Defina APP_URL com o endereço externo do serviço.')
    }
  }
  if (e.PORT) require(Number.isInteger(+e.PORT) && +e.PORT > 0 && +e.PORT < 65536, 'PORT inválida.')
  if (production) require(e.DATABASE_URL || e.ALLOW_SQLITE === '1', 'Defina DATABASE_URL para produção.')
  require(e.SETUP_CODE?.length >= 16, 'Defina SETUP_CODE com pelo menos 16 caracteres aleatórios.')
  if (e.ENCRYPTION_KEY)
    require(/^[0-9a-f]{64}$/i.test(e.ENCRYPTION_KEY), 'ENCRYPTION_KEY exige 64 dígitos hexadecimais.')
  if (e.MCP_TOKEN) require(e.MCP_TOKEN.length >= 32, 'MCP_TOKEN exige ao menos 32 caracteres.')
  if (e.DATABASE_URL) {
    try {
      const url = new URL(e.DATABASE_URL)
      const pg = pgOptions(e)
      if (url.hostname.endsWith('.vertraweb.app'))
        require(pg.ssl?.ca &&
          pg.ssl?.cert &&
          pg.ssl?.key, 'PostgreSQL da Vertra Cloud exige PG_CA, PG_CLIENT_CERT e PG_CLIENT_KEY.')
      require(!!e.PG_CLIENT_CERT === !!e.PG_CLIENT_KEY, 'Forneça o certificado e a chave de cliente juntos.')
      if (pg.ssl) createSecureContext(pg.ssl)
    } catch {
      errors.push('Confira a URL do PostgreSQL e o formato dos certificados PEM.')
    }
  }
  require(Object.hasOwn(plans, e.OWNER_PLAN || 'team'), 'OWNER_PLAN inválido.')
  group(
    ['GITHUB_APP_ID', 'GITHUB_WEBHOOK_SECRET', 'GITHUB_PRIVATE_KEY'],
    'Complete as três credenciais do GitHub App.',
  )
  if (e.GITHUB_PRIVATE_KEY) {
    try {
      require(createPrivateKey(e.GITHUB_PRIVATE_KEY.replaceAll('\\n', '\n')).asymmetricKeyType ===
        'rsa', 'Chave do GitHub App precisa ser RSA.')
    } catch {
      errors.push('Confira o PEM da chave privada do GitHub App.')
    }
  }
  group(
    ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
    'Defina a chave do Stripe e o segredo do webhook juntos.',
  )
  if (e.STRIPE_SECRET_KEY)
    require(['DEVELOPER', 'PRO', 'TEAM'].some(
      (k) => e['STRIPE_PRICE_' + k],
    ), 'Configure pelo menos um preço no Stripe.')
  return errors
}
