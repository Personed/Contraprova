import assert from 'node:assert/strict'
import { once } from 'node:events'
import { makeServer } from '../../server.js'
import samples from '../../web/demo.json' with { type: 'json' }
import { revision } from './check.mjs'

// A senha inicial fica no processo da homologação. O servidor temporário só escuta o loopback.
export async function verifyOnce(db, api, origin, password) {
  await db.query(
    'CREATE TABLE IF NOT EXISTS pilot_verified (revision text PRIMARY KEY, verified_at timestamptz NOT NULL DEFAULT now())',
  )
  if ((await db.query('SELECT 1 FROM pilot_verified WHERE revision=$1', [revision])).rowCount) return
  const server = makeServer({ api, revision, token: '', origin: '' }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const root = 'http://127.0.0.1:' + server.address().port + '/api/'
  let cookie = ''
  const call = async (action, body) => {
    const headers = { origin, 'x-counter': '1', 'content-type': 'application/json' }
    if (cookie) headers.cookie = cookie
    const res = await fetch(root + action, {
      headers,
      redirect: 'error',
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    })
    assert.equal(res.status, 200)
    if (action === 'login') {
      cookie = res.headers.get('set-cookie')?.split(';')[0] || ''
      assert.ok(cookie.startsWith('__Host-counter='))
    }
    return res.json()
  }
  try {
    const { open, setup } = await call('session')
    assert.equal(open, false)
    assert.equal(setup, false)
    try {
      await call('login', { name: 'observador71', password })
      const data = await call('state')
      assert.equal(data.role, 'owner')
      assert.equal(data.config.stripe, false)
      assert.equal(data.config.checkoutPaused, true)
      assert.equal(data.config.brain, true)
      assert.equal(data.projects.length, 1)
      assert.equal(data.current.name, 'Revisão 71')
      assert.equal(data.historyTotal, 1)
      const item = await call('run?p=' + data.current.id + '&id=' + data.runs[0].id)
      assert.deepEqual(item.report, samples[2])
    } finally {
      if (cookie) await call('logout', {})
    }
    assert.ok(!(await call('session')).name)
    await db.query('INSERT INTO pilot_verified(revision) VALUES ($1) ON CONFLICT DO NOTHING', [revision])
    console.log(
      'Observador verificado. Login e logout, projeto isolado, 32 combinações, Brain e checkout pausado.',
    )
  } finally {
    server.close()
  }
}
