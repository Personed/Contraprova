import { Client } from 'pg'
import { checkVector } from '../platform/brain/migrate.mjs'
import { pgOptions } from '../platform/store.mjs'
import { validateConfig } from '../platform/config.mjs'
const errors = validateConfig(process.env)
if (errors.length) {
  for (const message of errors) console.error('• ' + message)
  process.exitCode = 1
} else {
  if (process.argv.includes('--db')) {
    if (!process.env.DATABASE_URL) throw Error('Defina DATABASE_URL para verificar PostgreSQL e pgvector.')
    const client = new Client(pgOptions(process.env))
    try {
      await client.connect()
      await client.query('BEGIN READ ONLY')
      await checkVector(client)
      await client.query('ROLLBACK')
      console.log('PostgreSQL e pgvector disponíveis. Nenhuma migração executada.')
    } catch (error) {
      console.error(
        error.message?.includes('pgvector') || ['42883', '42704', '58P01'].includes(error.code)
          ? 'Verifique a extensão pgvector e o search_path no PostgreSQL.'
          : 'Não foi possível validar o PostgreSQL. Confira acesso, endereço e TLS.',
      )
      process.exitCode = 1
    } finally {
      await client.end()
    }
  } else
    console.log(
      'Configuração válida. A verificação é local. Banco e serviços são conectados somente durante o uso.',
    )
  console.log('Banco selecionado', process.env.DATABASE_URL ? 'PostgreSQL' : 'SQLite')
  if (!process.env.ENCRYPTION_KEY)
    console.warn('Chaves de IA por projeto desabilitadas até configurar ENCRYPTION_KEY.')
}
