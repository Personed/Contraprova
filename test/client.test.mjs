import test from 'node:test'
import assert from 'node:assert/strict'
import { pgOnly, isolatedPostgres } from './postgres.mjs'
import { site, rule, sample } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'
async function panel(t, options) {
  const fixture = await site(t, options)
  const { root } = fixture
  const owner = options?.secondary ? fixture.browser() : fixture.owner
  if (options?.secondary) await owner.signup('assinante')
  const { w, q } = await openPanel(t, root, owner)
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
  await until(() => q('dialog [data-act="reviewMapping"]'))
  assert.ok(!q('dialog').textContent.includes(proof.id))
  assert.equal(q('[data-act="reviewMapping"]').dataset.id, proof.id)
  assert.equal(q('dialog [data-act="selectProof"]'), null)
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

test('A visão geral destaca uma divergência intermediária e abre a mesma matriz no laboratório', async (t) => {
  const { w, q, action } = await panel(t)
  const report = sample(false)
  report.rows[5].value = 1750
  report.rows.reverse()
  report.unit = 'créditos'
  report.rule = 'Saldo <em>pessoal</em>'
  const saved = await action('import', { report })
  q('[data-act="refresh"]').click()
  await until(() => q('#latest svg'))
  assert.match(q('#readout').textContent, /1\.750 créditos/)
  assert.match(q('#readout').textContent, /\+550/)
  assert.match(q('#readout').textContent, /A\+C/)
  assert.match(q('.signal').textContent, /Versão final passou/)
  assert.match(q('#latest svg').getAttribute('aria-label'), /C 1\.750/)
  assert.equal(q('.signal em'), null)
  q('.signal [data-act="run"]').click()
  await until(() => q('#dialog.evidence')?.open)
  assert.ok(w.location.hash.endsWith('/' + saved.id))
  const visible = () => w.document.querySelectorAll('dialog tbody tr:not([hidden])').length
  assert.equal(visible(), 1)
  assert.match(q('dialog tbody tr:not([hidden])').textContent, /A\+C/)
  q('dialog [data-value=""]').click()
  assert.equal(visible(), 8)
  q('dialog a[href^="#laboratorio/"]').click()
  await until(() => q('#value')?.textContent === '1.750')
  assert.equal(q('#group').textContent, 'A+C')
  assert.equal(q('#title').textContent, report.rule)
  assert.equal(q('#title em'), null)
  assert.equal(w.document.querySelectorAll('.cell').length, 8)
  q('#all').click()
  assert.equal(q('#value').textContent, '1.200')
  q('#reset').click()
  assert.equal(w.document.querySelectorAll('.cell').length, 32)
})
test('Os filtros combinam origem e resultado e preservam a seleção ao voltar da evidência', async (t) => {
  const { w, q, action } = await panel(t)
  const unstable = sample(false)
  unstable.rows[3] = { mask: 3, value: null, error: 'unstable' }
  await action('import', { report: unstable })
  await action('import', { report: sample() })
  w.location.hash = 'execucoes'
  await until(() => q('#history'))
  q('[data-act="refresh"]').click()
  await until(() => q('#history tbody'))
  const filter = (key, v) => q(`[data-group="${key}"][data-value="${v}"]`).click()
  filter('Resultado', 'incomplete')
  filter('Origem', 'worker')
  assert.match(q('#history').textContent, /Nenhuma execução/)
  filter('Origem', 'upload')
  assert.equal(w.document.querySelectorAll('#history tbody tr').length, 1)
  assert.match(q('#history').textContent, /Inconclusivo/)
  q('#history [data-act="run"]').click()
  await until(() => q('#dialog.evidence')?.open)
  assert.match(q('dialog tbody tr:not([hidden])').textContent, /unstable/)
  w.history.back()
  await until(() => !q('#dialog').open)
  assert.equal(q('[data-value="incomplete"]').getAttribute('aria-pressed'), 'true')
  assert.equal(w.document.querySelectorAll('#history tbody tr').length, 1)
})
test('O editor valida o objeto JSON localmente e escapa os valores da prévia', async (t) => {
  const { w, q } = await panel(t)
  q('[data-act="rule"]').click()
  const field = q('[name="input"]')
  for (const invalid of ['{', 'null', '[]', '123', JSON.stringify({ v: 'à'.repeat(2501) })]) {
    field.value = invalid
    field.dispatchEvent(new w.Event('input', { bubbles: true }))
    assert.equal(field.checkValidity(), false)
  }
  field.value = '{"texto":"<em>teste</em>"}'
  field.dispatchEvent(new w.Event('input', { bubbles: true }))
  assert.equal(field.checkValidity(), true)
  assert.match(q('#preview pre').textContent, /<em>teste<\/em>/)
  assert.equal(q('#preview em'), null)
})
test('A conta de leitura pode investigar, mas não editar regras ou administrar projetos', async (t) => {
  const { root, action, owner, browser } = await site(t)
  const invite = await owner.request('invite', { role: 'viewer' })
  const reader = browser()
  await reader.signup('visitante', invite.code)
  await action('rule', rule)
  await action('import', { report: sample() })
  const { w, q } = await openPanel(t, root, reader)
  await until(() => q('#latest svg'))
  assert.ok(q('[data-act="run"]'))
  assert.equal(q('[data-act="project"],[data-act="rule"],[data-act="import"]'), null)
  w.location.hash = 'regras'
  await until(() => q('#rule-detail'))
  assert.equal(q('[data-act="approve"],[data-act="archive"],[data-act="rule"],[data-act="generate"]'), null)
})

test('#4 · prévia lista o caso, titular reconhece a versão e a resolução preserva vínculos', async (t) => {
  const { action, owner, root, state } = await site(t)
  const { id: ruleId } = await action('rule', rule)
  await action('decide', { ruleId, status: 'approved' })
  const bad = await action('import', { ruleId, report: sample() })
  const issueId = (await state()).analysis[0].id
  await action('regression', { action: 'protect', issueId })
  const next = await action('rule', { ...rule, supersedes: ruleId })
  const { w, q } = await openPanel(t, root, owner, root + '/#regras')
  const click = (name) => q('[data-act="' + name + '"]').click()
  const confirm = () => q('dialog form').requestSubmit()
  click('approve')
  await until(() => q('dialog [name="impact"]'))
  assert.match(q('dialog').textContent, /Casos afetados · 1/)
  assert.ok(q('dialog').textContent.includes(issueId.slice(0, 8)))
  confirm()
  await until(() => !q('dialog').open && !q('[data-act="approve"]'))
  const proof = await action('import', { ruleId: next.id, report: sample(false) })
  w.location.hash = 'execucoes'
  await until(() => q('[data-act="resolve"]'))
  click('resolve')
  await until(() => q('[data-act="selectProof"]'))
  assert.match(q('#proofs').textContent, /exige confirmação do titular/)
  click('selectProof')
  assert.ok(q('dialog [data-action="equivalent"]'))
  assert.match(q('dialog .comparison').textContent, /8\/8 passaram/)
  assert.match(q('dialog .comparison').textContent, /2\.500 tokens1\.200 tokensCorrigida/)
  q('dialog [name="reason"]').value = 'Regra equivalente validada com o mesmo teste'
  confirm()
  await until(() => q('#findings').textContent.includes('Resolvida'))
  assert.equal(q('#findings [data-act="run"]').dataset.id, bad.id)
  assert.ok(q('#findings [data-id="' + proof.id + '"]'))
})

test('#6 · pendência no painel, na medição e no laboratório, com a base aprovada', async (t) => {
  const { root, owner, action } = await site(t)
  const report = sample(false)
  report.rows[1] = { mask: 1, value: null, error: 'unstable' }
  report.rows[3].value = 2000
  await action('import', { report })
  const { q, w } = await openPanel(t, root, owner)
  await until(() => q('#readout')?.textContent.includes('Mínimo pendente'))
  w.location.hash = 'execucoes'
  await until(() => q('#findings'))
  assert.match(q('#findings').textContent, /Mínimo pendente · A\+B · falta A \(medição instável\)/)
  q('#findings [data-act="run"]').click()
  await until(() => q('dialog.evidence'))
  assert.match(q('dialog').textContent, /Mínimo pendente · A\+B/)
  q('dialog a[href^="#laboratorio/"]').click()
  await until(() => q('#finding')?.textContent.includes('Mínimo pendente'))
  assert.match(q('#detail').textContent, /falta A/)
})

test('#5 · painel mostra o Check individual e preserva a falha do lote', async (t) => {
  const { fixture } = await import('./checks-fixture.mjs')
  const f = await fixture(t)
  await f.action('settings', { checkScope: 'individual' })
  const job = await f.start()
  await f.complete(job, 200, { 2: 2100 })
  await f.drain()
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  assert.match(q('#jobs').textContent, /PR #1 individual · passou/)
  q('#jobs [data-act="run"]').click()
  await until(() => q('dialog.evidence'))
  assert.match(q('dialog').textContent, /Check do PR #1 · Aprovado/)
  assert.match(q('dialog').textContent, /Outros mínimos · #2/)
  assert.match(q('dialog').textContent, /Divergiu/)
})
