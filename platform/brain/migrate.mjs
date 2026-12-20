import { readFileSync } from 'node:fs'

const migration = readFileSync(new URL('./003.sql', import.meta.url), 'utf8')

export async function migrateBrain(client, version) {
  // Checar também ao reabrir uma base já migrada, inclusive depois de restaurar um backup.
  const { rowCount } = await client.query(`
    SELECT 1 FROM pg_extension e
    JOIN pg_type t ON t.typnamespace=e.extnamespace AND t.typname='vector'
    WHERE e.extname='vector' AND pg_type_is_visible(t.oid)`)
  if (!rowCount)
    throw Error(
      'PostgreSQL exige pgvector. Provisione CREATE EXTENSION vector na base de DATABASE_URL e inclua o schema da extensão no search_path.',
    )
  // Um catálogo restaurado pode apontar para bibliotecas ausentes no servidor de destino.
  await client.query("SELECT vector_dims('[1]'::vector), '[1]'::vector <-> '[0]'::vector")
  if (version < 3) {
    await client.query(migration)
    await client.query('UPDATE cp_version SET version=3 WHERE id=1')
  }
}
