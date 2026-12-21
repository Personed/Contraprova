import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { site, rule, sample } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { pgOnly, isolatedPostgres } from './postgres.mjs'
import { openStore } from '../platform/store.mjs'
import { readerView } from '../platform/reader.mjs'

async function pages(t, store) {
  const s = await site(t, store ? { store: { tx: store.tx, close: async () => {} } } : {})
  const { owner, p, action, api, state } = s
  const { id: ruleId } = await action('rule', rule)
  await action('decide', { ruleId, status: 'approved' })
  const commits = ['a', 'b', 'c', 'd'].map((x) => x.repeat(40))
  const bad = await action('import', { ruleId, report: { ...sample(), commits } })
  const issueId = (await state()).analysis[0].id
  await action('regression', { action: 'protect', issueId })
  const proof = await action('import', { ruleId, report: { ...sample(false), commits } })
  const outsider = s.browser()
  await outsider.signup('outro')
  const second = await outsider.request('project', { name: 'Outro' })
  const { key } = await action('mcpkey')
  const id = (i) => i.toString(16).padStart(24, '0')
  const stamp = Date.now() + 10000
  await api.store.tx(async (db) => {
    for (const project of [p.id, second.id]) {
      for (let i = 1; i <= 64; i++) {
        const key = id(i)
        const job = {
          id: key,
          rules: [],
          at: proof.at,
          status: 'waiting',
          heads: [],
          lease: 'privada',
          request: [],
          receipt: 'oculto',
        }
        await db.put('job', project, key, job, stamp)
        const issue = {
          id: key,
          key,
          ruleId,
          title: 'Caso ' + i,
          last: bad.at,
          lastRun: bad.id,
          minimal: ['A'],
          status: 'open',
        }
        await db.put('open', project, key, issue, stamp)
        await db.put('finding', project, key, issue, stamp)
        await db.put(
          'run',
          project,
          key,
          { ...bad, id: key, report: sample(), title: 'Execução ' + i },
          stamp,
        )
      }
    }
  })
  const list = (kind, cursor = '', extra = '') =>
    owner.request(kind + '?p=' + p.id + '&cursor=' + encodeURIComponent(cursor) + extra)
  const filter = '&issueId=' + issueId
  return { ...s, ruleId, outsider, second, issueId, proof, bad, key, list, filter }
}

async function verifyPages(s) {
  const { list, state, owner, p, api, key, proof, filter, ruleId, outsider, second, issueId } = s
  const info = await state()
  assert.equal(info.openTotal, 65)
  assert.equal(info.jobsPage.total, 64)
  assert.equal(info.findingsPage.total, 65)
  const view = await api.store.tx((db) => readerView(db, key))
  assert.equal(view.regressions.length, 30)
  assert.equal(view.regressionsTruncated, true)
  assert.equal(view.regressionsTotal, 65)
  for (const [kind, total] of [
    ['open', 65],
    ['findings', 65],
    ['jobs', 64],
    ['proofs', 66],
  ]) {
    let cursor = ''
    const seen = new Set()
    do {
      const page = await list(kind, cursor, filter)
      assert.equal(page.total, total)
      for (const item of page.items) {
        assert.ok(!seen.has(item.id))
        seen.add(item.id)
        for (const field of ['lease', 'receipt', 'request', 'report']) assert.ok(!(field in item))
        if (kind === 'proofs') assert.equal(item.reason === null, item.id === proof.id)
      }
      cursor = page.next
    } while (cursor)
    assert.equal(seen.size, total)
    if (kind === 'open') assert.ok(seen.has(issueId))
    if (kind === 'proofs') assert.ok(seen.has(proof.id))
    await outsider.request(kind + '?p=' + p.id + '&cursor=' + filter, null, 404)
    await owner.request(kind + '?p=' + second.id + '&cursor=' + filter, null, 404)
  }
  const query = filter + '&ruleId=' + ruleId + '&source=upload&revision=BBBB&date=' + proof.at.slice(0, 10)
  const selected = await list('proofs', '', query)
  assert.equal(selected.total, 2)
  assert.equal(selected.items.find((x) => !x.reason).id, proof.id)
  assert.equal((await list('proofs', '', filter + '&source=worker')).total, 0)
  await owner.request('jobs?p=' + p.id + '&cursor=inválido', null, 400)
  await owner.request('proofs?p=' + p.id + filter + '&cursor=&revision=%25', null, 400)
}

test('#6 · páginas estáveis com datas empatadas e isolamento por projeto em SQLite', async (t) => {
  await verifyPages(await pages(t))
})
test('#6 · paginação e filtros no PostgreSQL embarcado', async (t) => {
  const store = await openStore({}, new PGlite())
  t.after(() => store.close())
  await verifyPages(await pages(t, store))
})
test('#6 · páginas com filtros e dois espaços no PostgreSQL real', pgOnly, async (t) => {
  const { connect } = await isolatedPostgres(t)
  await verifyPages(await pages(t, await connect()))
})

test('#6 · acesso à prova antiga pelo painel e recusa após atualização concorrente', async (t) => {
  const { owner, root, proof, action, ruleId, bad, state, issueId } = await pages(t)
  const { q, w } = await openPanel(t, root, owner, root + '/#execucoes')
  const click = (action) => q('[data-act="' + action + '"]').click()
  const submit = () => q('dialog form').requestSubmit()
  click('toggleCases')
  await until(() => q('#findings').textContent.includes('Ver todas'))
  for (const n of [2, 3]) {
    q('#findings [data-act="pageNext"]').click()
    await until(() => q('#findings').textContent.includes('Página ' + n))
    assert.equal(w.document.activeElement.id, 'findings')
  }
  click('resolve')
  await until(() => q('dialog #proofs'))
  assert.equal(q('dialog [data-act="selectProof"]'), null)
  q('dialog [name="revision"]').value = 'bbbb'
  submit()
  await until(() => q('dialog [data-act="selectProof"]'))
  click('selectProof')
  assert.equal(q('dialog [name="runId"]').value, proof.id)
  await action('import', { ruleId, report: bad.report })
  submit()
  await until(() => q('dialog .form-error')?.textContent.includes('atualizado'))
  assert.equal((await state()).openTotal, 65)
  const page = await owner.request(
    'proofs?p=' + bad.scope.project + '&issueId=' + issueId + '&cursor=&revision=bbbb',
  )
  assert.equal(page.items.find((x) => x.id === proof.id).reason, 'stale_proof')
})

test('#6 · navegar além de 50 ensaios e voltar à primeira página sem perder o foco', async (t) => {
  const { owner, root } = await pages(t)
  const { q, w } = await openPanel(t, root, owner, root + '/#fila')
  q('#jobs [data-act="pageNext"]').click()
  await until(() => q('#jobs')?.textContent.includes('Página 2'))
  assert.equal(w.document.activeElement.id, 'jobs')
  assert.equal(q('#jobs [data-act="pageNext"]'), null)
  q('#jobs [data-act="pageBack"]').click()
  await until(() => q('#jobs')?.textContent.includes('Página 1'))
  assert.equal(w.document.activeElement.id, 'jobs')
})
