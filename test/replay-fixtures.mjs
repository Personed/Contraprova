import assert from 'node:assert/strict'
import { site } from './helpers.mjs'

const sentinel = 'SENTINELA_PRIVADA_54'
const image = 'sha256:' + 'b'.repeat(64)
const capabilities = { protocol: 1, replay: 1, replayImage: image }
const fixed = () => ({
  format: 'counter/replay/1',
  kind: 'synthetic',
  tables: [{ table: 't1', columns: ['c1'], rows: [[915743], [12]] }],
  migrations: [
    {
      up: [{ op: 'add', table: 't1', column: 'c2', value: 'clock' }],
      down: [{ op: 'drop', table: 't1', column: 'c2' }],
    },
  ],
  probe: { table: 't1', column: 'c2', expected: ['clock', 'clock'] },
})
function broken() {
  const plan = fixed()
  plan.migrations[0].up[0].column = 'c3'
  plan.migrations[0].down[0].column = 'c3'
  return plan
}
const clean = { probe: 'match', changed: [2, 2], restored: [true] }
async function setup(t, env = {}) {
  const f = await site(t, { env })
  const channel = await f.action('incident-source', { source: 'datadog', action: 'create' })
  const timestamp = String(Date.now() - 1000)
  const response = await fetch(f.root + channel.path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + channel.key, 'content-type': 'application/json' },
    body: JSON.stringify({ id: '54', transition: 'Triggered', timestamp, body: sentinel }),
  })
  assert.equal(response.status, 200)
  const page = (actor = f.owner) => actor.request('incidents?p=' + f.p.id)
  const [incident] = (await page()).items
  const { key } = await f.action('key')
  const runner = (op, body, status) =>
    f.owner.request('runner/' + op, body, status, { authorization: 'Bearer ' + key })
  const authorize = (plan = fixed(), status = 200, overrides = {}) =>
    f.action(
      'replay-source',
      {
        action: 'authorize',
        incident: incident.id,
        plan,
        confirmed: true,
        ...overrides,
      },
      status,
    )
  const schedule = (s, requestId = 'request-replay-54', status = 200, overrides = {}) =>
    f.action('replay', { sourceId: s.id, revision: s.revision, requestId, ...overrides }, status)
  const discard = (s, status) =>
    f.action('replay-source', { action: 'discard', sourceId: s.id, revision: s.revision }, status)
  return { ...f, key, page, incident, runner, authorize, schedule, discard, scope: f.p.w + '/' + f.p.id }
}
function proof(job, trial = clean) {
  return { id: job.id, lease: job.lease, revision: job.replay.revision, trials: [trial, trial] }
}

export { sentinel, image, capabilities, fixed, broken, clean, setup, proof }
