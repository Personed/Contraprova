import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { site, rule, sample } from './helpers.mjs'
import * as matrix from '../lib/matrix.mjs'
import { setTimeout as delay } from 'node:timers/promises'
async function until(cb) {
  for (let i = 0; i < 100; i++) {
    if (cb()) return
    await delay(20)
  }
  assert.fail('Estado esperado ausente · ' + String(cb))
}
test('Painel com sessão real renderiza telas e grava versão de regra sem interpretar HTML do usuário', async (t) => {
  const { root, owner, action } = await site(t)
  const data = await fetch(root).then((r) => r.text())
  const dom = new JSDOM(data, { url: root, runScripts: 'outside-only' })
  const w = dom.window,
    doc = w.document,
    q = (s) => doc.querySelector(s)
  t.after(() => w.close())
  w.scrollTo = () => {}
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  w.fetch = (path, opts) =>
    fetch(root + path, { ...opts, headers: { ...opts.headers, cookie: owner.cookie } })
  Object.assign(w, matrix)
  const code = readFileSync(new URL('../client/console.mjs', import.meta.url), 'utf8').replace(
    /^import [^\n]+/m,
    '',
  )
  w.eval(code)
  await until(() => q('#view'))
  q('[data-act="rule"]').click()
  q('[name="name"]').value = 'Saldo <em>do cliente</em>'
  q('[name="description"]').value = 'Créditos não podem duplicar'
  q('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => !q('dialog').open)
  w.location.hash = 'regras'
  await until(() => q('[data-act="approve"]'))
  assert.equal(q('h3 em'), null)
  q('[data-act="approve"]').click()
  q('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => q('#view')?.textContent.includes('Aprovada'))
  const base = sample(false)
  base.rows[0].value = 1201
  await action('import', { report: base })
  await action('import', { report: sample() })
  await action('audit', { diff: 'diff --git a/test/app.js b/test/app.js\n+test.skip("incompleto")' })
  q('[data-act="refresh"]').click()
  await until(() => q('[data-act="refresh"]')?.disabled === false)
  const sections = [
    ['execucoes', 'Base divergente · final passou'],
    ['auditoria', 'Forte'],
    ['fila', 'Conectar máquina'],
    ['agentes', 'Comparar agentes'],
    ['integracoes', 'Provedor e regras'],
    ['equipe', 'Pessoas'],
    ['planos', 'Developer'],
    ['inicio', 'Última medição'],
  ]
  for (const [hash, needle] of sections) {
    w.location.hash = hash
    await until(() => q('#view')?.textContent.includes(needle))
  }
  q('[data-act="run"]').click()
  await until(() => q('#dialog').open)
  assert.match(q('dialog').textContent, /A\+B\+C/)
  assert.equal(q('dialog table tbody').children.length, 8)
})
