import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { isolatedPostgres, pgOnly } from './postgres.mjs'
import { delivery, planOf, race, late } from './delivery-fixtures.mjs'
import { judgeReplay } from '../platform/replay.mjs'
import { validateReplay } from '../lib/replay.mjs'

const analyze = async (plan) => (await import('../lib/deliveries.mjs')).analyzeDeliveries(plan)
const writes = (s) => s.sequence.filter((e) => e.action === 'write')
const applied = (s) => writes(s).filter((e) => e.effect === 'applied')
const footprint = (s) => s.sequence.map((e) => e.effect)
const observation = (s) => ({ effects: footprint(s), reduced: s.reduction ? footprint(s.reduction) : null })

test('#55 · a barreira conserva duas leituras antes da escrita e a chave atômica impede a duplicação', async () => {
  const original = await analyze(race())
  const steps = original.sequence.filter((e) => e.target === 'r1')
  assert.deepEqual(
    steps.map((e) => [e.atMs, e.action, e.effect]),
    [
      [5, 'read', 'fresh'],
      [15, 'read', 'fresh'],
      [15, 'write', 'applied'],
      [15, 'write', 'applied'],
    ],
  )
  const failure = original.firstDivergence
  assert.equal(failure.reason, 'duplicate_write')
  assert.equal(failure.atMs, 15)
  assert.equal(failure.step, 6)
  assert.equal(failure.expectedEffect, 'ignored')
  assert.equal(failure.actualEffect, 'applied')
  assert.equal(original.sequence[failure.step - 1].delivery, failure.delivery)
  const fixed = await analyze(race(true))
  assert.equal(fixed.firstDivergence, null)
  assert.equal(fixed.reduction, null)
  assert.equal(applied(fixed).filter((e) => e.target === 'r1').length, 1)
  const serial = race()
  for (const d of serial.deliveries) delete d.barrier
  assert.equal((await analyze(serial)).firstDivergence, null)
})

test('#55 · webhook atrasado regride uma versão e o controle monotônico preserva a mais recente', async () => {
  const observed = await analyze(late())
  assert.deepEqual(
    writes(observed).map((s) => [s.delivery, s.atMs]),
    [
      [2, 30],
      [3, 40],
      [1, 1200],
    ],
  )
  assert.equal(observed.firstDivergence.reason, 'stale_webhook')
  assert.equal(observed.firstDivergence.delivery, 1)
  assert.equal(observed.firstDivergence.atMs, 1200)
  assert.deepEqual(
    writes(observed.reduction).map((s) => s.delivery),
    [2, 1],
  )
  const fixed = await analyze(late(true))
  assert.equal(fixed.firstDivergence, null)
  assert.deepEqual(
    writes(fixed).map((s) => s.effect),
    ['applied', 'applied', 'ignored'],
  )
  assert.equal(
    applied(fixed)
      .filter((s) => s.service === 'webhook')
      .at(-1).version,
    2,
  )
})

test('#55 · falha antes do efeito e confirmação perdida têm relógios e tentativas distintas', async () => {
  const first = delivery({ fault: 'before', retryMs: 25, delayMs: 100 })
  const second = delivery({ target: 'r2', sentMs: 200, fault: 'after', retryMs: 60 })
  const s = await analyze(planOf([first, second], 'always'))
  assert.deepEqual(
    s.sequence.map((e) => [e.atMs, e.attempt, e.action]),
    [
      [100, 1, 'unavailable'],
      [125, 2, 'read'],
      [125, 2, 'write'],
      [200, 1, 'read'],
      [200, 1, 'write'],
      [200, 1, 'lost_ack'],
      [260, 2, 'read'],
      [260, 2, 'write'],
    ],
  )
  assert.equal(s.firstDivergence.reason, 'duplicate_write')
  assert.equal(s.firstDivergence.attempt, 2)
  assert.deepEqual(
    s.reduction.sequence.map((e) => e.action),
    ['read', 'write', 'lost_ack', 'read', 'write'],
  )
  const fixed = await analyze(planOf([first, second], 'atomic'))
  assert.equal(fixed.firstDivergence, null)
  assert.equal(applied(fixed).length, 2)
})

test('#55 · a semente desempata os instantes e o relógio não depende da hora real ou de serviços', async (t) => {
  const plan = planOf(
    [delivery({ copies: 3, barrier: 'b1' }), delivery({ service: 'webhook', copies: 2 })],
    'atomic',
    'version',
  )
  const before = structuredClone(plan)
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Acesso externo'))
  t.mock.method(Date, 'now', () => assert.fail('Relógio de parede'))
  t.mock.method(Math, 'random', () => assert.fail('Sorteio externo'))
  const a = await analyze(plan)
  assert.deepEqual(await analyze(structuredClone(plan)), a)
  assert.deepEqual(plan, before)
  assert.equal(a.seed, 55)
  assert.ok(a.sequence.every((e) => e.atMs === 0))
  assert.equal(applied(a).length, 2)
  const orders = new Set()
  for (let seed = 0; seed < 12; seed++) {
    const s = await analyze({ ...plan, seed })
    orders.add(
      writes(s)
        .map((e) => e.delivery + '.' + e.copy)
        .join(','),
    )
  }
  assert.ok(orders.size > 1)
  assert.equal(network.mock.callCount(), 0)
})

test('#55 · redução reexecuta em estado vazio, remove ruído e mantém a primeira divergência', async () => {
  const plan = planOf([
    delivery({ target: 'r2' }),
    delivery({ barrier: 'b1', copies: 3 }),
    delivery({ target: 'r3', sentMs: 500, copies: 3 }),
  ])
  const full = await analyze(plan)
  assert.equal(full.firstDivergence.reason, 'duplicate_write')
  const small = full.reduction
  assert.ok(small.attempts > 0)
  assert.equal(small.sequence.length, 4)
  assert.equal(small.firstDivergence.delivery, full.firstDivergence.delivery)
  assert.equal(small.firstDivergence.copy, full.firstDivergence.copy)
  assert.equal(small.firstDivergence.reason, full.firstDivergence.reason)
  assert.equal(small.firstDivergence.step, 4)
  assert.ok(small.sequence.every((s) => s.delivery === 2))
  assert.equal(applied(small).length, 2)
  // Tirar o participante lento muda o relógio e elimina o atraso que causou a falha.
  const delayed = await analyze(
    planOf([
      delivery({ service: 'webhook', version: 1, barrier: 'b1' }),
      delivery({ service: 'webhook', version: 2, sentMs: 10 }),
      delivery({ target: 'r3', sentMs: 20, barrier: 'b1' }),
      delivery({ target: 'r4', sentMs: 30 }),
    ]),
  )
  assert.equal(delayed.firstDivergence.reason, 'stale_webhook')
  assert.deepEqual([...new Set(delayed.reduction.sequence.map((s) => s.delivery))].sort(), [1, 2, 3])
})

test('#55 · plano fechado proíbe URL, instruções, credenciais, tempo ou fan-out ilimitados', async () => {
  const { compileDeliveries } = await import('../lib/delivery-postgres.mjs')
  const secret = 'SENTINELA_PRIVADA_55'
  const invalid = [
    (p) => (p.seed = -1),
    (p) => (p.seed = 2 ** 32),
    (p) => (p.seed = 0.5),
    (p) => (p.kind = 'live'),
    (p) => (p.policy.write = '__proto__'),
    (p) => (p.policy.webhook = 'latest'),
    (p) => (p.token = secret),
    (p) => (p.deliveries = []),
    (p) => (p.deliveries = Array(13).fill(delivery())),
    (p) => (p.deliveries = Array(12).fill(delivery({ copies: 3 }))),
    (p) => (p.deliveries[0].service = 'https://example.invalid/' + secret),
    (p) => (p.deliveries[0].target = 'r1; SELECT 1'),
    (p) => (p.deliveries[0].body = secret),
    (p) => (p.deliveries[0].version = 0),
    (p) => (p.deliveries[0].version = '1'),
    (p) => (p.deliveries[0].sentMs = -1),
    (p) => (p.deliveries[0].delayMs = 60001),
    (p) => (p.deliveries[0].copies = 4),
    (p) => (p.deliveries[0].copies = 0),
    (p) => (p.deliveries[0].barrier = 'b2'),
    (p) => (p.deliveries[0].barrier = 'hidden'),
    (p) => (p.deliveries[0].retryMs = 1),
    (p) => (p.deliveries[0].fault = 'before'),
    (p) => Object.assign(p.deliveries[0], { fault: 'after', retryMs: 0 }),
    (p) => (p.deliveries[0].sql = secret),
    (p) => (p.deliveries[0].delayMs = null),
  ]
  for (const mutate of invalid) {
    const plan = race()
    mutate(plan)
    for (const fn of [validateReplay, compileDeliveries])
      assert.throws(
        () => fn(plan),
        (e) => !e.message.includes(secret),
        String(mutate),
      )
  }
  validateReplay(race())
})

test('#55 · o servidor recusa aprovação inventada, redução omitida, resultado trocado e dados fora do formato', async () => {
  const broken = race()
  const trial = observation(await analyze(broken))
  const good = observation(await analyze(race(true)))
  assert.equal(judgeReplay(broken, [trial, trial]).status, 'failed')
  assert.equal(judgeReplay(race(true), [good, good]).status, 'passed')
  const invalid = [
    good,
    { ...trial, reduced: null },
    { ...trial, secret: 'SENTINELA_PRIVADA_55' },
    { ...trial, effects: trial.effects.slice(1) },
    { ...trial, reduced: ['fresh'] },
    { ...trial, effects: trial.effects.map((e) => (e === 'fresh' ? 'seen' : e)) },
  ]
  for (const bad of invalid)
    assert.throws(
      () => judgeReplay(broken, [bad, bad]),
      (e) => e.status === 422,
    )
  assert.throws(
    () => judgeReplay(broken, [trial]),
    (e) => e.status === 422,
  )
  const unstable = structuredClone(trial)
  unstable.effects[5] = 'ignored'
  assert.equal(judgeReplay(broken, [trial, unstable]).status, 'incomplete')
})

test('#55 · PostgreSQL embarcado reproduz o original e o reduzido em duas execuções independentes', async (t) => {
  const { compileDeliveries } = await import('../lib/delivery-postgres.mjs')
  const db = new PGlite()
  t.after(() => db.close())
  for (const plan of [
    race(),
    race(true),
    late(),
    late(true),
    planOf([delivery({ fault: 'after', retryMs: 10 })], 'always'),
    planOf([delivery({ fault: 'after', retryMs: 10 })], 'atomic'),
    planOf([delivery({ fault: 'before', retryMs: 30 }), delivery({ copies: 3 })], 'atomic'),
    planOf(
      [
        delivery({ fault: 'before', retryMs: 25, barrier: 'b2', copies: 2 }),
        delivery({ service: 'webhook', version: 4, sentMs: 10, fault: 'after', retryMs: 20 }),
        delivery({ service: 'webhook', version: 2, delayMs: 30 }),
      ],
      'atomic',
      'version',
      0xffffffff,
    ),
  ]) {
    const expected = await analyze(plan)
    const trials = []
    for (let i = 0; i < 2; i++) {
      const result = await db.exec(compileDeliveries(plan))
      const report = result.flatMap((r) => r.rows).find((row) => row.report).report
      assert.deepEqual(report, observation(expected))
      trials.push(report)
    }
    const verdict = judgeReplay(plan, trials)
    assert.equal(verdict.status, expected.firstDivergence ? 'failed' : 'passed')
    assert.deepEqual(verdict.result.sequence, expected.sequence)
    assert.deepEqual(verdict.result.reduction, expected.reduction)
  }
})

test(
  '#55 · duas sessões PostgreSQL atravessam a mesma barreira e a correção grava uma única vez',
  pgOnly,
  async (t) => {
    const { deliveryProgram } = await import('../lib/delivery-postgres.mjs')
    const { admin, env } = await isolatedPostgres(t)
    const peer = new Client(env.DATABASE_URL)
    await peer.connect()
    t.after(() => peer.end())
    const clients = [admin, peer]
    for (const write of ['check', 'atomic']) {
      const plan = planOf([delivery({ barrier: 'b1', copies: 2 })], write)
      const { setup, steps, report } = deliveryProgram(plan)
      const { sequence } = await analyze(plan)
      // Só no schema descartável da CI as duas sessões compartilham as tabelas.
      await admin.query(setup.replaceAll('CREATE TEMP TABLE', 'CREATE TABLE'))
      const run = (index) => clients[sequence[index].copy - 1].query(steps[index])
      await Promise.all([run(0), run(1)])
      await Promise.all([run(2), run(3)])
      const row = (await admin.query(report)).rows[0].report
      assert.deepEqual(row.effects.slice(0, 2), ['fresh', 'fresh'])
      const expected = write === 'check' ? 2 : 1
      assert.equal(row.effects.filter((v) => v === 'applied').length, expected)
      const stored = await admin.query('SELECT count(*)::int AS total FROM sim_receipts WHERE run=1')
      assert.equal(stored.rows[0].total, expected)
      await admin.query('DROP TABLE sim_log, sim_receipts, sim_state')
    }
  },
)
