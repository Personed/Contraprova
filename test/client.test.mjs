import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { pgOnly, isolatedPostgres } from './postgres.mjs'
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
async function panel(t, options) {
  const fixture = await site(t, options)
  const { root } = fixture
  const owner = options?.secondary ? fixture.browser() : fixture.owner
  if (options?.secondary) await owner.signup('assinante')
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
  return { ...fixture, owner, w, q }
}

test('Painel com sessão real renderiza telas e grava versão de regra sem interpretar HTML do usuário', async (t) => {
  const { action, w, q } = await panel(t)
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

test('#1 · titular revisa a correspondência no painel antes de vincular a prova', async (t) => {
  const { action, w, q, state } = await panel(t)
  const { id: ruleId } = await action('rule', rule)
  await action('decide', { ruleId, status: 'approved' })
  const commits = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40))
  await action('import', { ruleId, report: { ...sample(), commits } })
  const issueId = (await state()).analysis[0].id
  await action('regression', { issueId, action: 'protect' })
  const after = [...commits.slice(0, 3), 'e'.repeat(40)]
  const proof = await action('import', { ruleId, report: { ...sample(false), commits: after } })
  w.location.hash = 'execucoes'
  await until(() => q('[data-act="refresh"]'))
  q('[data-act="refresh"]').click()
  await until(() => q('[data-act="resolve"]'))
  q('[data-act="resolve"]').click()
  await until(() => q('dialog [name="runId"]'))
  assert.ok(!q('dialog').textContent.includes(proof.id))
  q('dialog [name="runId"]').value = proof.id
  assert.ok(q('[data-act="reviewMapping"]'))
  q('[data-act="reviewMapping"]').click()
  await until(() => q('[data-action="map"]'))
  assert.ok(q('dialog').textContent.includes(commits[3]))
  assert.ok(q('dialog').textContent.includes(after[3]))
  q('dialog [name="reason"]').value = 'Conferi os três commits após o rebase'
  q('dialog form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => !q('dialog').open)
  q('[data-act="resolve"]').click()
  await until(() => q('dialog').textContent.includes(proof.id))
  assert.equal((await state()).analysis[0].status, 'open')
})

test('#10 · painel apresenta cada token uma vez e remove o segredo ao fechar', pgOnly, async (t) => {
  const { env } = await isolatedPostgres(t)
  const { w, q } = await panel(t, { env })
  const click = (name) => q('[data-act="' + name + '"]').click()
  const submit = () =>
    q('dialog form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  w.location.hash = 'integracoes'
  await until(() => q('[data-act="createToken"]'))
  click('createToken')
  q('dialog [name="agent"]').value = 'autoria'
  assert.equal(q('dialog [name="access"]').value, 'read')
  submit()
  await until(() => q('dialog pre') && q('[data-act="rotateToken"]'))
  const key = q('dialog pre').textContent
  assert.ok(/^cpm_/.test(key))
  click('close')
  assert.ok(!w.document.body.textContent.includes(key))
  const previous = q('[data-act="rotateToken"]').dataset.id
  click('rotateToken')
  submit()
  await until(() => q('dialog pre') && q('dialog pre').textContent !== key)
  click('close')
  await until(() => q('[data-act="revokeToken"]') && q('[data-act="revokeToken"]').dataset.id !== previous)
  click('revokeToken')
  submit()
  await until(() => !q('[data-act="revokeToken"]'))
})

test('#25 · painel preserva o portal na pausa e libera nova compra após o cancelamento', async (t) => {
  const { env, owner, api, q, w } = await panel(t, {
    secondary: true,
    env: {
      APP_URL: 'https://app.example',
      STRIPE_SECRET_KEY: 'sk_test_local',
      STRIPE_WEBHOOK_SECRET: 'whsec_local',
      STRIPE_PRICE_PRO: 'price_pro',
    },
  })
  const buy = () => q('[data-act="pay"]')
  const portal = () => q('[data-act="portal"]')
  const refresh = () => q('[data-act="refresh"]').click()
  const subscription = async (status, id) => {
    await api.store.tx(async (db) => {
      const ws = await db.get('space', '', owner.workspace)
      await db.put('space', '', ws.id, {
        ...ws,
        customer: 'cus_test',
        subscriptionStatus: status,
        subscription: id,
      })
    })
    refresh()
  }
  w.location.hash = 'planos'
  await until(buy)
  assert.equal(buy().dataset.id, 'pro')
  assert.equal(portal(), null)
  await subscription('past_due', 'sub_test')
  await until(() => q('#view').textContent.includes('Pagamento pendente'))
  assert.ok(portal())
  assert.equal(buy(), null)
  env.STRIPE_CHECKOUT_PAUSED = '1'
  await subscription('canceled', null)
  await until(() => q('#view').textContent.includes('Novas compras estão suspensas'))
  assert.ok(portal())
  assert.equal(buy(), null)
  env.STRIPE_CHECKOUT_PAUSED = '0'
  refresh()
  await until(buy)
  assert.ok(portal())
})
