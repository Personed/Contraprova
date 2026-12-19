import { Client } from 'pg'
import { randomBytes } from 'node:crypto'
import { openStore } from '../platform/store.mjs'

// Testes concorrentes usam pools distintos, sem compartilhar a fila JS do store.
export const pgOnly = {
  skip: !process.env.CP_TEST_POSTGRES && 'Defina CP_TEST_POSTGRES para PostgreSQL real',
}
export async function isolatedPostgres(t) {
  const admin = new Client(process.env.CP_TEST_POSTGRES)
  await admin.connect()
  const schema = 'm0_' + randomBytes(10).toString('hex')
  await admin.query('CREATE SCHEMA ' + schema)
  await admin.query('SET search_path TO ' + schema)
  const url = new URL(process.env.CP_TEST_POSTGRES)
  url.searchParams.set('options', '-c search_path=' + schema)
  const env = { DATABASE_URL: url.href, PG_LOCAL: '1' }
  const stores = []
  t.after(async () => {
    await Promise.all(stores.map((s) => s.close()))
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE')
    await admin.end()
  })
  async function connect() {
    const store = await openStore(env)
    stores.push(store)
    return store
  }
  return { admin, env, connect }
}
