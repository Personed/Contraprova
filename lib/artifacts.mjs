import { createHash } from 'node:crypto'
import { mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { canonical } from './measurement.mjs'

const hash = (...parts) => {
  const digest = createHash('sha256')
  for (const part of parts) digest.update(part)
  return digest.digest('hex')
}

// O artefato contém apenas objetos Git da preparação, nunca uma medição.
export function artifactKey({ project, source, image, tool, options }) {
  return hash(canonical(['counter/git-pack/1', project, source, image, tool, options]))
}

export function openArtifacts({ directory, project, maxBytes = 128 * 1024 * 1024, ttlSeconds = 3600 }) {
  if (
    !project ||
    !directory ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > 1024 ** 3 ||
    !Number.isSafeInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > 604800
  )
    throw Error('Configuração de artefatos inválida.')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const file = join(directory, hash(project) + '.sqlite')
  const db = new DatabaseSync(file, { timeout: 5000 })
  try {
    chmodSync(file, 0o600)
    db.exec('PRAGMA auto_vacuum=FULL')
    db.exec(
      'CREATE TABLE IF NOT EXISTS artifacts (key TEXT PRIMARY KEY, created INTEGER NOT NULL, expires INTEGER NOT NULL, tip TEXT NOT NULL, digest TEXT NOT NULL, pack BLOB NOT NULL)',
    )
    db.exec('CREATE INDEX IF NOT EXISTS artifact_age ON artifacts(created)')
  } catch (error) {
    db.close()
    throw error
  }
  const remove = db.prepare('DELETE FROM artifacts WHERE key=?')
  const read = db.prepare('SELECT * FROM artifacts WHERE key=?')
  const insert = db.prepare(
    'INSERT OR IGNORE INTO artifacts(key,created,expires,tip,digest,pack) VALUES (?,?,?,?,?,?)',
  )
  const expire = db.prepare('DELETE FROM artifacts WHERE expires<=? OR created<=? OR created>?')
  const evict = db.prepare(
    'DELETE FROM artifacts WHERE key IN (SELECT key FROM (SELECT key, SUM(length(pack)) OVER (ORDER BY created DESC,rowid DESC) AS bytes FROM artifacts) WHERE bytes>?)',
  )
  // Serializar expiração, inserção e limite entre processos no mesmo host.
  function transaction(operation) {
    const now = Date.now()
    db.exec('BEGIN IMMEDIATE')
    try {
      expire.run(now, now - ttlSeconds * 1000, now)
      const value = operation(now)
      evict.run(maxBytes)
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const checksum = (key, tip, created, expires, pack) =>
    hash(JSON.stringify([key, tip, created, expires]), pack)
  return {
    maxBytes,
    get(key) {
      return transaction(() => {
        const entry = read.get(key)
        if (!entry) return null
        const { tip, pack, created, expires, digest } = entry
        if (pack.length > maxBytes || checksum(key, tip, created, expires, pack) !== digest) {
          remove.run(key)
          return null
        }
        return { tip, pack: Buffer.from(pack) }
      })
    },
    put(key, { tip, pack }) {
      if (
        !Buffer.isBuffer(pack) ||
        !pack.length ||
        pack.length > maxBytes ||
        !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tip)
      )
        return
      transaction((now) => {
        const expires = now + ttlSeconds * 1000
        insert.run(key, now, expires, tip, checksum(key, tip, now, expires, pack), pack)
      })
    },
    remove(key) {
      remove.run(key)
    },
    close() {
      db.close()
    },
  }
}
