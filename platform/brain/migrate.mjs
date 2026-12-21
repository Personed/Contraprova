import { readFileSync } from 'node:fs'

const migrations = [3, 4].map((version) => ({
  version,
  sql: readFileSync(new URL('./00' + version + '.sql', import.meta.url), 'utf8'),
}))
export const currentVersion = migrations.at(-1).version

export async function checkVector(client) {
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
}

export async function migrateBrain(client, version) {
  await checkVector(client)
  for (const step of migrations) {
    if (version >= step.version) continue
    await client.query(step.sql)
    await client.query('UPDATE cp_version SET version=$1 WHERE id=1', [step.version])
  }
}
