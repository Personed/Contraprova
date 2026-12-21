import test from 'node:test'
import assert from 'node:assert/strict'
import { hash } from '../platform/common.mjs'
import { runner } from '../platform/jobs.mjs'
import { openStore, queueQuery } from '../platform/store.mjs'
import { isolatedPostgres, pgOnly } from './postgres.mjs'

const id = (i) => i.toString(16).padStart(24, '0')
const key = 'synthetic'
async function add(db, p, i, stamp, extra = {}) {
  const job = {
    id: id(i),
    p,
    w: 'lab',
    base: 'a'.repeat(40),
    heads: [],
    request: [],
    rules: [],
    attempts: 0,
    status: 'waiting',
    ...extra,
  }
  await db.put('job', p, job.id, job, stamp)
  await db.put('queue', p, job.id, { id: job.id }, stamp)
}
async function exercise(first, second, t, admin) {
  const stress = admin && process.env.CP_STRESS === '1'
  const count = stress ? 5000 : 1050,
    rounds = stress ? 500 : 25
  const now = Date.now()
  await first.tx(async (db) => {
    await db.put('runner', '', hash(key), { w: 'lab', p: 'p' })
    await db.put('project', 'lab', 'p', { id: 'p', w: 'lab', workerHash: hash(key) })
    await add(db, 'other', 0, now - 9000)
    await add(db, 'p', 0, now - 8000, { status: 'running', attempts: 1, until: now + 600000 })
    await add(db, 'p', 1, now - 7000, { status: 'running', attempts: 3, until: now - 1 })
    await add(db, 'p', 3, now - 6000)
    await add(db, 'p', 2, now - 6000, { status: 'running', attempts: 1, until: now - 1, lease: hash('old') })
    for (let i = 4; i < count; i++) await add(db, 'p', i, now - count + i)
    const legacy = (await db.list('queue', 'p', 1000)).reverse()
    assert.equal(legacy[0].id, id(count - 1000))
  })
  if (admin) {
    await admin.query('ANALYZE cp_items')
    const plans = []
    for (const [sql, args] of [
      [
        'SELECT body FROM cp_items WHERE kind=$1 AND scope=$2 ORDER BY stamp DESC,id DESC LIMIT 1000',
        ['queue', 'p'],
      ],
      [queueQuery(true), ['p', now]],
    ]) {
      const ms = []
      let plan
      for (let i = 0; i < 30; i++) {
        const [
          {
            'QUERY PLAN': [result],
          },
        ] = (await admin.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + sql, args)).rows
        ms.push(result['Execution Time'])
        plan = result.Plan
      }
      ms.sort((a, b) => a - b)
      const flatten = (node) => [
        node['Node Type'] + (node['Index Name'] ? ' ' + node['Index Name'] : ''),
        ...(node.Plans || []).flatMap(flatten),
      ]
      plans.push({ steps: flatten(plan), p50: ms[14], p95: ms[28] })
    }
    t.diagnostic(JSON.stringify({ plans }))
  }
  const claim = (s) => s.tx((db) => runner(db, key, 'claim', { protocol: 1 }))
  const seen = new Set(),
    waits = [],
    latencies = []
  for (let round = 0; round < rounds; round++) {
    const start = performance.now()
    const pair = await Promise.all([claim(first), claim(second)])
    latencies.push(performance.now() - start)
    assert.deepEqual(pair.map((x) => x.id).sort(), [id(2 + 2 * round), id(3 + 2 * round)])
    await first.tx(async (db) => {
      for (const j of pair) {
        assert.ok(!seen.has(j.id))
        seen.add(j.id)
        const row = await db.get('job', 'p', j.id)
        assert.equal(row.lease, hash(j.lease))
        assert.ok(row.timing.selectMs >= 0)
        waits.push(row.timing.waitMs)
      }
      if (stress) {
        for (const { id } of pair) {
          await db.remove('queue', 'p', id)
          const job = await db.get('job', 'p', id)
          await db.put('job', 'p', id, { ...job, status: 'done', lease: null })
        }
        await add(db, 'p', count + 2 * round, Date.now())
        await add(db, 'p', count + 2 * round + 1, Date.now())
      } else await add(db, 'p', count + round, Date.now())
    })
  }
  await first.tx(async (db) => {
    assert.equal((await db.get('job', 'p', id(1))).status, 'error')
    assert.equal((await db.get('job', 'p', id(2))).attempts, 2)
    assert.equal((await db.nextQueued('other', Date.now())).job.id, id(0))
    assert.equal((await db.nextQueued('p', Date.now())).job.id, id(2 + 2 * rounds))
  })
  await assert.rejects(
    first.tx((db) => runner(db, key, 'extend', { id: id(2), lease: 'old' })),
    /expirada/,
  )
  const stats = (values) => {
    values.sort((a, b) => a - b)
    return [0.5, 0.95, 1].map((p) => Number(values[Math.ceil(p * values.length) - 1].toFixed(2)))
  }
  t.diagnostic(
    JSON.stringify({ count, rounds, unique: seen.size, waitMs: stats(waits), twoClaimsMs: stats(latencies) }),
  )
}

test('#21 · fila antiga, reservas e desempate em SQLite', async (t) => {
  const store = await openStore({ DB_FILE: ':memory:' })
  t.after(store.close)
  await exercise(store, store, t)
})
test('#21 · dois executores e mais de mil trabalhos no PostgreSQL', pgOnly, async (t) => {
  const pg = await isolatedPostgres(t)
  await exercise(await pg.connect(), await pg.connect(), t, pg.admin)
})
