import { currentVersion, migrateBrain } from './brain/migrate.mjs'
import { brainFor } from './brain/index.mjs'
import { migrateChecks } from './checks.mjs'
import { migrateCases } from './evidence.mjs'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Pool } from 'pg'
import { requireThat as check } from './common.mjs'
const versionSchema = [
  'CREATE TABLE IF NOT EXISTS cp_version (id integer PRIMARY KEY, version integer NOT NULL)',
  'INSERT INTO cp_version VALUES (1,1) ON CONFLICT(id) DO NOTHING',
]
const itemSchema = [
  'CREATE TABLE IF NOT EXISTS cp_items (kind text NOT NULL, scope text NOT NULL, id text NOT NULL, stamp bigint NOT NULL, body text NOT NULL, PRIMARY KEY (kind,scope,id))',
  'CREATE INDEX IF NOT EXISTS cp_list ON cp_items (kind,scope,stamp DESC)',
  "CREATE INDEX IF NOT EXISTS cp_queue_fifo ON cp_items (scope,stamp,id) WHERE kind='queue'",
  'CREATE INDEX IF NOT EXISTS cp_time ON cp_items (kind,stamp)',
]
// O marcador preserva a ordem de entrada mesmo após uma renovação.
export function queueQuery(
  pg,
  allowReplay = true,
  matchImage = false,
  allowDeliveries = true,
  allowProof = true,
) {
  const field = (name) => (pg ? "(j.body::json->>'" + name + "')" : "json_extract(j.body,'$." + name + "')")
  const replayFormat = pg ? "j.body::json->'replay'->>'format'" : "json_extract(j.body,'$.replay.format')"
  const image = pg ? "j.body::json->'replay'->>'image'" : "json_extract(j.body,'$.replay.image')"
  // Buscar pelo índice primário antes de decodificar o JSON. Sem LIMIT interno,
  // o otimizador pode materializar todos os trabalhos para filtrar uma única reserva.
  const match = "kind='job' AND scope=q.scope AND id=q.id"
  const join = pg
    ? `JOIN LATERAL (SELECT body FROM cp_items WHERE ${match} LIMIT 1) j ON true`
    : "JOIN cp_items j ON j.kind='job' AND j.scope=q.scope AND j.id=q.id"
  return `SELECT q.stamp,j.body FROM cp_items q
    ${join}
    WHERE q.kind='queue' AND q.scope=$1
      ${allowReplay ? '' : 'AND ' + field('replay') + ' IS NULL'}
      ${allowReplay && !allowDeliveries ? 'AND ' + replayFormat + ' IS NULL' : ''}
      ${allowProof ? '' : 'AND ' + field('incidentProof') + ' IS NULL'}
      ${matchImage ? 'AND COALESCE(' + image + ', $3) = $3' : ''}
      AND ${field('status')} IN ('waiting','running')
      AND COALESCE(CAST(${field('until')} AS bigint),0) <= $2
    ORDER BY q.stamp,q.id LIMIT 1`
}
function repo(query, pg) {
  const rows = async (q, a = []) => (await query(q, a)).rows
  return {
    async nextQueued(scope, at, allowReplay = true, image = null, allowDeliveries = true, allowProof = true) {
      const start = performance.now()
      const args = image ? [scope, at, image] : [scope, at]
      const [row] = await rows(queueQuery(pg, allowReplay, Boolean(image), allowDeliveries, allowProof), args)
      if (!row) return null
      return {
        job: JSON.parse(row.body),
        waitMs: Math.max(0, at - Number(row.stamp)),
        selectMs: Math.round((performance.now() - start) * 100) / 100,
      }
    },
    async dueTask(at) {
      const [task] = await rows(
        "SELECT body FROM cp_items WHERE kind='task' AND scope='' AND stamp<=$1 ORDER BY stamp,id LIMIT 1",
        [at],
      )
      return task ? JSON.parse(task.body) : null
    },
    async *scan(kind, scope = null) {
      let cursor = null
      for (;;) {
        const args = [kind]
        let filter = 'kind=$1'
        if (scope !== null) filter += ' AND scope=$' + args.push(scope)
        if (cursor)
          filter += ' AND (scope,id)>($' + args.push(cursor.scope) + ',$' + args.push(cursor.id) + ')'
        const batch = await rows(
          'SELECT scope,id,body FROM cp_items WHERE ' + filter + ' ORDER BY scope,id LIMIT 100',
          args,
        )
        for (const row of batch) yield { scope: row.scope, id: row.id, value: JSON.parse(row.body) }
        if (batch.length < 100) return
        cursor = batch.at(-1)
      }
    },
    // Os itens legados usam apenas o ID do projeto no escopo. Um ID ambíguo
    // após uma importação não pode conceder acesso a nenhum dos espaços.
    async tokenProject({ w, p }) {
      const [row] = await rows(
        `SELECT body FROM cp_items WHERE kind='project' AND scope=$1 AND id=$2
          AND NOT EXISTS (SELECT 1 FROM cp_items WHERE kind='project' AND id=$2 AND scope<>$1)`,
        [w, p],
      )
      return row ? JSON.parse(row.body) : null
    },
    async get(k, s, id) {
      const [r] = await rows('SELECT body FROM cp_items WHERE kind=$1 AND scope=$2 AND id=$3', [k, s, id])
      return r ? JSON.parse(r.body) : null
    },
    async getMany(kind, scope, ids) {
      const keys = [...new Set(ids)]
      if (!keys.length) return new Map()
      const slots = keys.map((_, i) => '$' + (i + 3)).join(',')
      const records = await rows(
        'SELECT id,body FROM cp_items WHERE kind=$1 AND scope=$2 AND id IN (' + slots + ')',
        [kind, scope, ...keys],
      )
      return new Map(records.map(({ id, body }) => [id, JSON.parse(body)]))
    },
    async put(k, s, id, data, at = Date.now()) {
      await query(
        'INSERT INTO cp_items(kind,scope,id,stamp,body) VALUES($1,$2,$3,$4,$5) ON CONFLICT(kind,scope,id) DO UPDATE SET body=excluded.body,stamp=excluded.stamp',
        [k, s, id, at, JSON.stringify(data)],
      )
      return data
    },
    // Uma ida ao banco por lote. Uma repetição não renova o prazo de retenção.
    async insertIncidents(scope, entries) {
      const values = [scope]
      const param = (v) => '$' + values.push(v)
      const tuples = entries.map((entry) =>
        [
          "'incident'",
          '$1',
          param(entry.id),
          param(Date.parse(entry.observedAt)),
          param(JSON.stringify(entry)),
        ].join(','),
      )
      const stored = await rows(
        'INSERT INTO cp_items(kind,scope,id,stamp,body) VALUES (' +
          tuples.join('),(') +
          ') ON CONFLICT(kind,scope,id) DO NOTHING RETURNING id',
        values,
      )
      return stored.length
    },
    async list(k, s, limit = 1000, offset = 0) {
      const values = s === null ? [k] : [k, s]
      const fields = s === null ? '' : 'AND scope=$2'
      return (
        await rows(
          'SELECT body FROM cp_items WHERE kind=$1 ' +
            fields +
            ' ORDER BY stamp DESC,id DESC LIMIT $' +
            (values.length + 1) +
            ' OFFSET $' +
            (values.length + 2),
          [...values, limit, offset],
        )
      ).map((x) => JSON.parse(x.body))
    },
    // Ordenação total mesmo com vários registros no mesmo milissegundo.
    // O cursor só posiciona a página. Projeto e filtros vêm da consulta autenticada.
    async page(kind, scope, limit, cursor, filters = {}) {
      const values = [kind, scope]
      const param = (v) => '$' + values.push(v)
      let filter = 'kind=$1 AND scope=$2'
      if (kind === 'run') {
        const field = (key) => (pg ? "body::json->>'" + key + "'" : "json_extract(body,'$." + key + "')")
        for (const key of ['source', 'ruleId']) {
          if (filters[key]) filter += ' AND ' + field(key) + '=' + param(filters[key])
        }
        if (filters.date) filter += ' AND substr(' + field('at') + ',1,10)=' + param(filters.date)
        if (filters.revision) {
          const commits = pg
            ? "json_array_elements_text(body::json->'report'->'commits') AS commits(value)"
            : "json_each(body,'$.report.commits')"
          filter +=
            ' AND EXISTS (SELECT 1 FROM ' +
            commits +
            (filters.exact ? ' WHERE value = ' : ' WHERE value LIKE ') +
            param(filters.exact ? filters.revision : filters.revision + '%') +
            ')'
        }
      }
      const [{ total }] = await rows('SELECT count(*) AS total FROM cp_items WHERE ' + filter, values)
      if (cursor) {
        const match = /^(\d{1,16}):([A-Za-z0-9:._-]{1,200})$/.exec(cursor)
        check(match && Number.isSafeInteger(Number(match[1])), 'Página inválida.')
        filter += ' AND (stamp,id)<(' + param(match[1]) + ',' + param(match[2]) + ')'
      }
      const batch = await rows(
        'SELECT stamp,id,body FROM cp_items WHERE ' +
          filter +
          ' ORDER BY stamp DESC,id DESC LIMIT ' +
          param(limit + 1),
        values,
      )
      const last = batch[limit - 1]
      return {
        total: Number(total),
        next: batch.length > limit ? last.stamp + ':' + last.id : null,
        items: batch.slice(0, limit).map((row) => JSON.parse(row.body)),
      }
    },
    async count(k, s) {
      return Number(
        (await rows('SELECT count(*) AS total FROM cp_items WHERE kind=$1 AND scope=$2', [k, s]))[0].total,
      )
    },
    async remove(k, s, id) {
      await query('DELETE FROM cp_items WHERE kind=$1 AND scope=$2 AND id=$3', [k, s, id])
    },
    async clean(k, before) {
      await query('DELETE FROM cp_items WHERE kind=$1 AND stamp < $2', [k, before])
    },
    async expiredReplaySources(at) {
      return rows("DELETE FROM cp_items WHERE kind='replaySource' AND stamp <= $1 RETURNING scope,id", [at])
    },
  }
}
export function pgOptions(env) {
  const url = new URL(env.DATABASE_URL)
  if (!['postgres:', 'postgresql:'].includes(url.protocol))
    throw Error('DATABASE_URL deve apontar para PostgreSQL.')
  const ssl =
    env.PG_LOCAL === '1' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      ? false
      : { rejectUnauthorized: true }
  if (ssl && env.PG_CA) ssl.ca = env.PG_CA.replaceAll('\\n', '\n')
  if (ssl && env.PG_CLIENT_CERT && env.PG_CLIENT_KEY) {
    ssl.cert = env.PG_CLIENT_CERT.replaceAll('\\n', '\n')
    ssl.key = env.PG_CLIENT_KEY.replaceAll('\\n', '\n')
  }
  for (const k of [...url.searchParams.keys()]) if (k.startsWith('ssl')) url.searchParams.delete(k)
  return {
    connectionString: url.href,
    ssl,
    max: 5,
    connectionTimeoutMillis: 8000,
    statement_timeout: 15000,
    idle_in_transaction_session_timeout: 20000,
  }
}
export async function openStore(env = {}, emulator = null) {
  if (env.NODE_ENV === 'production' && (!env.DATABASE_URL || emulator))
    throw Error('Configure DATABASE_URL para produção.')
  const pg = Boolean(env.DATABASE_URL || emulator)
  const brain = pg && !emulator
  let getClient, close
  if (pg) {
    const pool = emulator || new Pool(pgOptions(env))
    if (!emulator) pool.on('error', () => console.error('PostgreSQL perdeu uma conexão ociosa.'))
    getClient = () => (emulator ? pool : pool.connect())
    close = () => (emulator ? pool.close() : pool.end())
  } else {
    const { DatabaseSync } = await import('node:sqlite')
    // Não abrir uma base vazia quando o desenvolvedor já tem histórico local.
    const current = '.data/counter.sqlite'
    const previous = '.data/contraprova.sqlite'
    const path = env.DB_FILE || (existsSync(current) || !existsSync(previous) ? current : previous)
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(path)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
    const adapter = {
      query(text, args = []) {
        const order = []
        const stmt = db.prepare(
          text.replace(/\$(\d+)/g, (_, n) => {
            order.push(args[Number(n) - 1])
            return '?'
          }),
        )
        return { rows: stmt.all(...order) }
      },
    }
    getClient = () => adapter
    close = () => db.close()
  }
  try {
    const c = await getClient()
    try {
      await c.query(pg ? 'BEGIN' : 'BEGIN IMMEDIATE')
      // Na primeira abertura a linha de versão ainda não existe para serializar o DDL.
      if (brain)
        await c.query("SELECT pg_advisory_xact_lock(hashtext(current_schema()), hashtext('cp_version'))")
      for (const q of versionSchema) await c.query(q)
      const { rows } = await c.query('SELECT version FROM cp_version WHERE id=1' + (pg ? ' FOR UPDATE' : ''))
      const version = rows[0].version
      if (version < 1 || version > (brain ? currentVersion : 2)) throw Error('Versão de banco incompatível.')
      // Usar a ordem de bloqueio de tx também no início de outra réplica. Até CREATE INDEX
      // IF NOT EXISTS pode bloquear escritas em cp_items enquanto a versão está ocupada.
      for (const q of itemSchema) await c.query(q)
      if (version === 1) {
        const db = repo((q, a) => c.query(q, a), pg)
        await migrateCases(db)
        await migrateChecks(db)
        await c.query('UPDATE cp_version SET version=2 WHERE id=1')
      }
      if (brain) await migrateBrain(c, version)
      await c.query('COMMIT')
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      c.release?.()
    }
  } catch (err) {
    await close()
    throw err
  }
  // Nenhum acesso externo durante estas transações. Serialização também entre réplicas PostgreSQL.
  let tail = Promise.resolve()
  function tx(fn) {
    const job = tail.then(async () => {
      const client = await getClient()
      let active = true
      try {
        await client.query(pg ? 'BEGIN' : 'BEGIN IMMEDIATE')
        if (pg) await client.query('SELECT version FROM cp_version WHERE id=1 FOR UPDATE')
        const query = (q, a) => {
          if (!active) throw Error('Transação encerrada.')
          return client.query(q, a)
        }
        const db = repo(query, pg)
        if (brain) {
          db.runDecisions = async (project, run) => {
            if (run.scope?.project !== project.id || !run.ruleId || !run.scope.contract || !run.started)
              return []
            return (
              await query(
                `SELECT DISTINCT d.id,d.revision,d.content AS text
              FROM brain_proofs b JOIN brain_decisions d ON d.workspace_id=b.workspace_id
                AND d.project_id=b.project_id AND d.id=b.decision_id
              WHERE b.workspace_id=$1 AND b.project_id=$2 AND b.run_id=$3
                AND b.run_revision=$4 AND b.rule_id=$5 AND b.rule_revision=$6
              ORDER BY d.revision DESC,d.id LIMIT 10`,
                [project.w, project.id, run.id, run.started, run.ruleId, run.scope.contract],
              )
            ).rows
          }
          db.clock = async () => (await query('SELECT clock_timestamp() AS instant')).rows[0].instant
          db.brain = (identity) => brainFor(db, query, identity)
        }
        const val = await fn(db)
        active = false
        await client.query('COMMIT')
        return val
      } catch (e) {
        active = false
        try {
          await client.query('ROLLBACK')
        } catch {}
        throw e
      } finally {
        client.release?.()
      }
    })
    tail = job.catch(() => {})
    return job
  }
  return {
    tx,
    driver: pg ? 'postgres' : 'sqlite',
    async close() {
      await tail
      await close()
    },
  }
}
