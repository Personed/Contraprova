import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { dispatch } from '../lib/agent.mjs'
import { configFile } from '../lib/audit-context.mjs'
import { analyze, FORMAT } from '../lib/matrix.mjs'
import { reportOf } from '../platform/projects.mjs'
import { sample, site } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'

const file = (name) => fileURLToPath(new URL('../' + name, import.meta.url))
const json = (name) => JSON.parse(readFileSync(file(name), 'utf8'))
const identity = { name: 'counter', version: '1.1.0-dev.0' }
const edition = `Counter · v${identity.version}`

test('O pacote e as duas entradas do lockfile identificam a versão de desenvolvimento', () => {
  const pkg = json('package.json')
  const lock = json('package-lock.json')
  for (const { name, version } of [pkg, lock, lock.packages['']])
    assert.deepEqual({ name, version }, identity)
})

test('O MCP anuncia a mesma versão do Counter nos dois protocolos', () => {
  for (const protocolVersion of ['2025-06-18', '2025-11-25']) {
    const { result } = dispatch({ id: 1, method: 'initialize', params: { protocolVersion } })
    assert.deepEqual(result.serverInfo, identity)
    assert.equal(result.protocolVersion, protocolVersion)
  }
})

test('O README aponta para as notas da versão comercial atual', () => {
  const readme = readFileSync(file('README.md'), 'utf8')
  const url = 'https://github.com/Personed/Counter/releases/tag/v1.0.1'
  assert.ok(readme.includes('**v1.0.1 Comercial**'))
  assert.ok(readme.includes(edition))
  assert.ok(readme.includes(`[Notas da versão](${url})`))
})

test('O painel, a entrada e o laboratório usam a identidade do pacote', async (t) => {
  const { root, owner } = await site(t)
  const { w, q } = await openPanel(t, root, owner)
  assert.match(w.document.title, /^Counter ·/)
  assert.equal(q('.brand').textContent, 'Counter')
  assert.equal(q('.sidebar .brand').title, edition)
  q('[data-act="logout"]').click()
  await until(() => q('.hero-foot'))
  assert.equal(q('.hero-foot span').textContent, edition)
  assert.match(await (await fetch(root + '/lab')).text(), /<title>Counter · Laboratório/)
})

test('O laboratório offline abre como Counter.html com as matrizes incorporadas', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'counter-offline-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  execFileSync(process.execPath, [file('offline.mjs')], { cwd })
  const html = readFileSync(join(cwd, 'Counter.html'), 'utf8')
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  t.after(() => window.close())
  assert.equal(window.document.querySelector('.brand').textContent, 'Counter')
  assert.equal(window.document.querySelectorAll('.cell').length, 32)
})

test('Relatórios anteriores preservam as medições e passam pela mesma validação', () => {
  assert.equal(FORMAT, 'counter/1')
  for (const demo of json('web/demo.json')) assert.equal(demo.format, FORMAT)
  const original = { ...sample(), format: 'contraprova/1' }
  const current = reportOf(original)
  assert.deepEqual(current, { ...original, format: FORMAT })
  assert.deepEqual(analyze(original), analyze(current))
  assert.throws(() => reportOf({ ...original, rows: original.rows.slice(1) }), { status: 422 })
  assert.throws(() => reportOf({ ...original, format: 'counter/2' }), { status: 422 })
})

test('Auditoria reconhece os dois caminhos de configuração e distingue arquivos comuns', () => {
  assert.ok(configFile.test('.counter/connect.txt'))
  assert.ok(configFile.test('.contraprova/connect.txt'))
  assert.ok(!configFile.test('src/counter/index.js'))
})

test('A sessão anterior continua válida até sair, sem trocar a conta do cookie novo', async (t) => {
  const { root, owner, browser } = await site(t, { env: { APP_URL: 'https://app.example' } })
  assert.match(owner.cookie, /^__Host-counter=/)
  const previous = owner.cookie.replace('__Host-counter=', '__Host-contraprova=')
  const other = browser()
  await other.signup('outro')
  const session = async (cookie) => (await fetch(root + '/api/session', { headers: { cookie } })).json()
  assert.equal((await session(previous)).name, 'titular')
  assert.equal((await session(previous + '; ' + other.cookie)).name, 'outro')
  assert.equal((await session(previous.replace('__Host-', ''))).name, undefined)
  const headers = { cookie: previous, 'content-type': 'application/json', 'x-contraprova': '1' }
  const logout = (extra) =>
    fetch(root + '/api/logout', { method: 'POST', headers: { ...headers, ...extra }, body: '{}' })
  assert.equal((await logout({ origin: 'https://outro.example' })).status, 403)
  assert.equal((await logout({ 'x-counter': '0' })).status, 403)
  const res = await logout()
  assert.equal(res.status, 200)
  const expired = res.headers.getSetCookie()
  for (const name of ['__Host-counter', '__Host-contraprova'])
    assert.ok(
      expired.some((s) => s.startsWith(name + '=;') && s.includes('Max-Age=0') && s.includes('Secure')),
    )
  assert.equal((await session(previous)).name, undefined)
})

test('SQLite local reutiliza a base existente e respeita DB_FILE', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'counter-data-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const script = `
    import { openStore } from ${JSON.stringify(new URL('../platform/store.mjs', import.meta.url).href)}
    const store = await openStore({ DB_FILE: process.argv[1] })
    await store.close()
  `
  const open = (...args) =>
    execFileSync(process.execPath, ['--input-type=module', '-e', script, ...args], { cwd })
  const current = join(cwd, '.data/counter.sqlite')
  const previous = join(cwd, '.data/contraprova.sqlite')
  open()
  assert.ok(existsSync(current))
  renameSync(current, previous)
  open()
  assert.ok(!existsSync(current))
  open('custom.sqlite')
  assert.ok(existsSync(join(cwd, 'custom.sqlite')))
})
