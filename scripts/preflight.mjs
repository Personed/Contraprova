import { validateConfig } from '../platform/config.mjs'
const errors = validateConfig(process.env)
if (errors.length) {
  for (const message of errors) console.error('• ' + message)
  process.exitCode = 1
} else {
  console.log(
    'Configuração válida. A verificação é local. Banco e serviços são conectados somente durante o uso.',
  )
  console.log('Banco selecionado', process.env.DATABASE_URL ? 'PostgreSQL' : 'SQLite')
  if (!process.env.ENCRYPTION_KEY)
    console.warn('Chaves de IA por projeto desabilitadas até configurar ENCRYPTION_KEY.')
}
