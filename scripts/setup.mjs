import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const settings = {
  NODE_ENV: 'development',
  APP_URL: 'http://localhost:8080',
  PORT: '8080',
  SETUP_CODE: randomBytes(24).toString('base64url'),
  ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  MCP_TOKEN: randomBytes(32).toString('base64url'),
  OWNER_PLAN: 'team',
  OPEN_SIGNUP: 0,
}
try {
  writeFileSync(
    '.env',
    Object.entries(settings)
      .map(([key, v]) => key + '=' + v)
      .join('\n') + '\n',
    { flag: 'wx', mode: 0o600 },
  )
  console.log(
    'Arquivo .env criado. Guarde as chaves e use o SETUP_CODE no primeiro cadastro. Para iniciar, rode npm run dev.',
  )
} catch (e) {
  if (e.code !== 'EEXIST') throw e
  console.error('Já existe um .env. As chaves foram preservadas.')
  process.exitCode = 1
}
