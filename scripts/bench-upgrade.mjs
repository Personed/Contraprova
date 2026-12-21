import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { postgresSandbox } from '../test/postgres.mjs'
import { openStore } from '../platform/store.mjs'
import { call } from '../test/brain-helpers.mjs'

const base = '2b25d301a7cc670f47ea8b9a8a80ab8181f023a7'
if (!process.env.CP_TEST_POSTGRES) throw Error('Use CP_TEST_POSTGRES em um banco descartável.')
const folder = mkdtempSync(join(tmpdir(), 'counter-upgrade-'))
const cleanup = []
try {
  const archive = execFileSync('git', ['archive', base], { maxBuffer: 32 * 1024 * 1024 })
  execFileSync('tar', ['-xf', '-', '-C', folder], { input: archive })
  symlinkSync(resolve('node_modules'), join(folder, 'node_modules'), 'junction')
  const old = (path) => import(pathToFileURL(join(folder, path)))
  const { site, rule, sample } = await old('test/helpers.mjs')
  const { openStore: previous } = await old('platform/store.mjs')
  const { call: write } = await old('test/brain-helpers.mjs')
  const pg = await postgresSandbox()
  cleanup.push(pg.close)
  const { action, p, owner, state, api } = await site({ after: (fn) => cleanup.push(fn) }, { env: pg.env })
  const { id: ruleId } = await action('rule', rule)
  await action('decide', { ruleId, status: 'approved' })
  await action('import', { report: sample(), ruleId })
  const issueId = (await state()).analysis[0].id
  await action('regression', { action: 'protect', issueId })
  await action('key')
  await action('job', { base: 'a'.repeat(40), heads: [{ sha: 'b'.repeat(40) }] })
  const scope = { workspaceId: owner.workspace, projectId: p.id }
  const decision = await write(api.store, 'decide', { key: 'criar', text: 'Preservar consumo' }, scope)
  await cleanup.pop()()
  const snapshot = async () => (await pg.admin.query('SELECT * FROM cp_items ORDER BY kind,scope,id')).rows
  const before = await snapshot()
  const times = {}
  for (const [phase, open] of [
    ['upgrade', openStore],
    ['second', openStore],
    ['readPrevious', previous],
    ['reapply', openStore],
  ]) {
    const start = performance.now()
    const store = await open(pg.env)
    try {
      await store.tx(async (db) => {
        assert.ok((await db.get('finding', p.id, issueId)).protectedBy)
        assert.equal(await db.count('queue', p.id), 1)
      })
      const decisions = await call(store, 'search', { text: 'consumo' }, scope)
      assert.equal(decisions.items[0].id, decision.id)
    } finally {
      await store.close()
    }
    times[phase] = Math.round(performance.now() - start)
    assert.deepEqual(await snapshot(), before, phase)
  }
  console.log(JSON.stringify({ base, unchanged: before.length, ms: times }))
} finally {
  for (const close of cleanup.reverse()) await close()
  rmSync(folder, { recursive: true, force: true })
}
