import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog, format } from '../lib/impact.mjs'
import { fixture, oldBase, newBase } from './checks-fixture.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { isolatedPostgres, pgOnly } from './postgres.mjs'

function batch(f, count = 8) {
  for (let number = 3; number <= count; number++) {
    const pr = structuredClone(f.prs[0])
    pr.number = number
    pr.head.sha = number.toString(16).padStart(40, '0')
    f.prs.push(pr)
  }
  f.remote.files = {}
  for (const pr of f.prs) change(f, pr.number, 'src/' + pr.number + '.js')
}
function change(f, number, ...names) {
  f.prs[number - 1].changed_files = names.length
  f.remote.files[number] = names.map((filename) => ({ filename, patch: '+const x=1' }))
}
async function index(f, sha, entries) {
  const files = Object.entries(entries).map(([path, facts], i) => ({
    path,
    facts,
    blob: String(i + 1).padStart(40, '0'),
  }))
  await f.action('impact', {
    index: { format, sha, files, base: null, removed: [], catalog: catalog(files) },
  })
}
const numbers = (job) => job.heads.map((h) => h.pr)
async function analyze(f, event = 'opened') {
  await f.pull(0, event)
  await f.drain()
  const job = await f.claim()
  assert.ok(job.id)
  return job
}
const policy = (changes = {}) => ({
  budget: 3,
  pinned: [5],
  excluded: [8],
  reason: 'Validar a correção do total',
  ...changes,
})
const detail = (selection, pr) => selection.candidates.find((x) => x.pr === pr)

test('#46 · oito PRs, contrato distante, recurso, código, desempate e ordem independente da lista', async (t) => {
  const f = await fixture(t)
  batch(f)
  change(f, 1, 'src/cart.js', 'src/pay.js', 'src/common.js')
  change(f, 6, 'src/common.js')
  change(f, 7, 'src/order.js')
  change(f, 8, 'src/coupon.js')
  const { id } = await f.action('rule', {
    name: 'Preço',
    unit: 'centavos',
    input: { test: 'test/price.js' },
    expected: 1,
  })
  await f.action('decide', { ruleId: id, status: 'approved' })
  await index(f, oldBase, {
    'src/cart.js': [],
    'src/coupon.js': [],
    'test/price.js': [
      ['import', '../src/cart.js', 1],
      ['import', '../src/coupon.js', 2],
    ],
    'src/pay.js': [['emit', 'order.created', 1]],
    'src/order.js': [['listen', 'order.created', 1]],
  })
  const first = await analyze(f)
  assert.deepEqual(numbers(first), [1, 8, 7, 6, 2])
  const { checks } = (await f.state()).jobs[0]
  assert.deepEqual(checks.excluded, [3, 4, 5])
  const s = checks.selection
  assert.equal(s.budget, 5)
  assert.equal(s.states, 32)
  assert.equal(detail(s, 8).contracts, 1)
  assert.equal(detail(s, 7).resources, 1)
  assert.equal(detail(s, 6).files, 1)
  assert.equal(detail(s, 3).decision, 'budget')
  assert.match(f.checks[0].output.summary, /#8.*contrato/i)
  assert.doesNotMatch(JSON.stringify(s), /order\.created|price\.js|const x/)
  f.remote.list = f.prs.toReversed()
  const second = await analyze(f, 'synchronize')
  assert.deepEqual(second.heads, first.heads)
  assert.deepEqual((await f.state()).jobs[0].checks.selection, s)
  await f.complete(first, 409)
})

test('#46 · um mínimo confirmado do executor tem prioridade sobre coincidência de arquivo', async (t) => {
  const f = await fixture(t)
  batch(f)
  f.remote.list = [f.prs[0], f.prs[2], f.prs[7]]
  const old = await analyze(f)
  assert.deepEqual(numbers(old), [1, 3, 8])
  await f.complete(old, 200, { 5: 900 })
  await f.drain()
  delete f.remote.list
  change(f, 7, 'src/1.js')
  const job = await analyze(f, 'synchronize')
  assert.deepEqual(numbers(job), [1, 8, 7, 2, 3])
  const { selection } = (await f.state()).jobs[0].checks
  assert.equal(detail(selection, 8).history, 1)
  assert.equal(detail(selection, 3).history, 0)
  // O novo resultado não pode mudar a escolha da própria execução.
  f.remote.list = f.prs.toReversed()
  await f.complete(job, 200, { 17: 600 })
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'failure')
  assert.match(f.checks.at(-1).output.summary, /#8.*histórico/i)
  assert.equal((await f.state()).usage, 2)
})

test('#46 · os dois SHAs do grafo, o nome anterior e as incertezas contam sem divulgar o patch', async (t) => {
  const f = await fixture(t)
  batch(f)
  change(f, 1, 'src/1.js', 'src/shared.js')
  change(f, 8, 'src/new.js')
  f.remote.files[8][0].previous_filename = 'src/shared.js'
  f.remote.files[8][0].patch = '+const PRIVATE_PATCH = 99'
  await index(f, oldBase, { 'src/1.js': [['table', 'orders', 1]] })
  await index(f, f.prs[6].head.sha, { 'src/7.js': [['table', 'orders', 2]] })
  const job = await analyze(f)
  assert.deepEqual(numbers(job), [1, 7, 8, 2, 3])
  const { selection } = (await f.state()).jobs[0].checks
  assert.equal(detail(selection, 7).uncertain, true)
  assert.equal(detail(selection, 8).files, 1)
  assert.doesNotMatch(JSON.stringify(await f.state()), /PRIVATE_PATCH/)
  assert.match(f.checks[0].output.summary, /incert/i)
})

test('#46 · orçamento, fixação e exclusão prevalecem, preservam o alvo e invalidam gerações', async (t) => {
  const f = await fixture(t)
  batch(f)
  change(f, 8, 'src/1.js')
  const first = await analyze(f)
  await f.action('settings', { selection: policy({ excluded: [8, 1] }) })
  await f.complete(first, 409)
  await f.drain()
  const job = await f.claim()
  assert.deepEqual(numbers(job), [1, 5, 2])
  const { checks } = (await f.state()).jobs[0]
  assert.deepEqual(checks.excluded, [3, 4, 6, 7, 8])
  assert.equal(detail(checks.selection, 5).decision, 'pinned')
  assert.equal(detail(checks.selection, 8).decision, 'excluded')
  assert.equal(checks.selection.states, 8)
  await f.action('settings', { selection: policy({ excluded: [1, 8] }) })
  await f.complete(job)
  await f.drain()
  const published = f.checks.at(-1)
  assert.equal(published.conclusion, 'success')
  assert.match(published.output.summary, /orçamento.*3.*8 estados/i)
  assert.match(published.output.summary, /#5.*fixad/i)
  assert.match(published.output.summary, /#8.*exclu/i)
  assert.doesNotMatch(published.output.summary, /Validar a correção/)
  assert.equal((await f.state()).usage, 2)
})

test('#46 · só o titular pode configurar listas válidas e justificadas dentro do orçamento', async (t) => {
  const f = await fixture(t)
  for (const invalid of [
    { budget: 0 },
    { budget: 6 },
    { budget: 1.5 },
    { pinned: [1, 2, 3] },
    { pinned: [8] },
    { excluded: [2, 2] },
    { pinned: ['2'] },
    { excluded: [-1] },
    { reason: '  ' },
    { reason: 'a\nb' },
  ])
    await f.action('settings', { selection: policy(invalid) }, 400)
  const guest = f.browser()
  await guest.signup('editor', (await f.action('invite', { role: 'editor' })).code)
  await guest.request('settings', { project: f.p.id, selection: policy() }, 403)
  await f.action('settings', { selection: policy({ pinned: [42] }), parallel: false })
  const job = await analyze(f)
  assert.deepEqual(numbers(job), [1])
  assert.equal((await f.state()).jobs[0].checks.selection.states, 2)
  assert.equal(
    f.calls.some(([, path]) => path.endsWith('/pulls')),
    false,
  )
})

async function changedBase(t, store) {
  const f = await fixture(t, store)
  batch(f)
  await index(f, oldBase, { 'src/1.js': [['route', '/cart', 1]], 'src/8.js': [['request', '/cart', 2]] })
  await index(f, newBase, { 'src/1.js': [['route', '/pay', 1]], 'src/6.js': [['request', '/pay', 2]] })
  const before = await analyze(f)
  assert.deepEqual(numbers(before), [1, 8, 2, 3, 4])
  await f.complete(before)
  f.move()
  await f.push()
  await f.drain()
  const after = await f.claim()
  assert.equal(after.base, newBase)
  assert.deepEqual(numbers(after), [1, 6, 2, 3, 4])
  assert.equal(f.checks.filter((c) => c.id === 100).at(-1).conclusion, 'action_required')
  f.remote.list = f.prs.toReversed()
  await f.complete(after)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  assert.equal((await f.state()).usage, 2)
}
test('#46 · mudar a base cancela a escolha e refaz os vínculos do SHA correto', (t) => changedBase(t))
test('#46 · PostgreSQL preserva a nova seleção até a publicação do Check', pgOnly, async (t) => {
  const { connect } = await isolatedPostgres(t)
  await changedBase(t, await connect())
})

for (const notify of [true, false]) {
  test(
    '#46 · uma candidata antes fora da matriz muda de SHA ' + (notify ? 'com evento' : 'sem aviso'),
    async (t) => {
      const f = await fixture(t)
      batch(f)
      const first = await analyze(f)
      assert.deepEqual(numbers(first), [1, 2, 3, 4, 5])
      await f.complete(first)
      if (notify) await f.drain()
      f.prs[7].head.sha = 'e'.repeat(40)
      change(f, 8, 'src/1.js')
      if (notify) await f.pull(7, 'synchronize')
      await f.drain()
      const { jobs } = await f.state()
      const replacement = jobs.find((j) => j.checks.pr === 1 && j.id !== first.id)
      assert.ok(replacement)
      assert.deepEqual(numbers(replacement), [1, 8, 2, 3, 4])
      assert.equal(f.checks.filter((c) => c.id === 100).at(-1).conclusion, 'action_required')
    },
  )
}

test('#46 · fixar não contorna a base, a origem, o rascunho nem a unicidade dos commits', async (t) => {
  const f = await fixture(t)
  batch(f)
  f.prs[1].draft = true
  f.prs[2].head.repo.id = 1111
  f.prs[3].head.sha = oldBase
  f.prs[5].head.sha = f.prs[7].head.sha
  f.prs[6].base.ref = 'dev'
  await f.action('settings', { selection: policy({ budget: 5, pinned: [2, 3, 4, 8], excluded: [] }) })
  const job = await analyze(f)
  assert.deepEqual(numbers(job), [1, 8, 5])
  const { selection, excluded } = (await f.state()).jobs[0].checks
  assert.deepEqual(excluded, [4, 6])
  assert.deepEqual(selection.unavailable, [2, 3, 4])
  assert.equal(detail(selection, 6).decision, 'duplicate')
  assert.ok(!f.calls.some(([, path]) => /\/pulls\/(2|3|4|7)\/files/.test(path)))
})

test('#46 · painel grava a política e detalha orçamento, motivo e candidatas que ficaram de fora', async (t) => {
  const f = await fixture(t)
  batch(f)
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#integracoes')
  q('[data-value=provider]').click()
  const form = q('form[data-action=settings]')
  assert.ok(form.elements.budget)
  form.elements.budget.value = '3'
  form.elements.pinned.value = '#5'
  form.elements.excluded.value = '8, 7'
  form.elements.reason.value = 'Conferir <bloco> de preços'
  form.requestSubmit()
  await until(() => !form.isConnected || form.querySelector('.form-error').textContent)
  assert.equal(form.querySelector('.form-error').textContent, '')
  assert.deepEqual(
    (await f.state()).current.selection,
    policy({ excluded: [7, 8], reason: 'Conferir <bloco> de preços' }),
  )
  const job = await analyze(f)
  assert.deepEqual(numbers(job), [1, 5, 2])
  const audit = await openPanel(t, f.root, f.owner, f.root + '/#auditoria')
  const view = audit.q('#view')
  assert.match(view.textContent, /orçamento.*3.*8 estados/i)
  assert.match(view.textContent, /Conferir <bloco> de preços/)
  assert.equal(view.querySelector('bloco'), null)
  assert.match(view.textContent, /#5.*fixad/i)
  assert.match(view.textContent, /#8.*exclu/i)
})

test('#46 · uma troca durante a coleta exige reler o lote antes de cobrar ou publicar', async (t) => {
  const f = await fixture(t)
  batch(f)
  const changes = f.remote.files[8]
  Object.defineProperty(f.remote.files, 8, {
    configurable: true,
    get() {
      f.prs[7].head.sha = 'f'.repeat(40)
      delete f.remote.files[8]
      change(f, 8, 'src/1.js')
      return changes
    },
  })
  await f.pull()
  await f.api.github.tick()
  assert.equal((await f.state()).usage, 0)
  assert.equal(f.checks.length, 0)
  await f.api.github.tick(Date.now() + 90000)
  const job = await f.claim()
  assert.deepEqual(numbers(job), [1, 8, 2, 3, 4])
  assert.equal(job.heads[1].sha, 'f'.repeat(40))
  assert.equal((await f.state()).usage, 1)
})

test('#46 · não há leitura dos arquivos das vizinhas sem disputa ou na confirmação do resultado', async (t) => {
  const f = await fixture(t)
  const files = () => f.calls.filter(([, path]) => path.endsWith('/files')).length
  const job = await f.start()
  assert.equal(files(), 1)
  await f.complete(job)
  await f.drain()
  assert.equal(files(), 1)
  batch(f)
  change(f, 8, ...Array.from({ length: 101 }, (_, i) => 'src/file' + i + '.js'))
  f.calls.length = 0
  const large = await analyze(f, 'synchronize')
  assert.equal(files(), 8)
  assert.equal(detail((await f.state()).jobs[0].checks.selection, 8).partial, true)
  await f.complete(large)
  await f.drain()
  assert.equal(files(), 8)
  assert.match(f.checks.at(-1).output.summary, /arquivos.*parcial/i)
})

test('#46 · limites de política não migram para outro vínculo e entradas desconhecidas não apagam a lista', async (t) => {
  const f = await fixture(t)
  await f.action('settings', { selection: policy() })
  await f.action('settings', { selection: { pin: [4] } }, 400)
  assert.deepEqual((await f.state()).current.selection, policy())
  await f.action('disconnect')
  assert.equal((await f.state()).current.selection, undefined)
})

test('#46 · página cheia sem o alvo, troca concorrente e escolha idêntica em três ordens', async (t) => {
  const f = await fixture(t)
  batch(f, 101)
  change(f, 101, 'src/1.js')
  const page = f.prs.slice(1)
  f.remote.list = page
  const changes = f.remote.files[101]
  Object.defineProperty(f.remote.files, 101, {
    configurable: true,
    get() {
      f.prs[0].head.sha = 'f'.repeat(40)
      delete f.remote.files[101]
      f.remote.files[101] = changes
      return changes
    },
  })
  await f.pull()
  await f.api.github.tick()
  assert.equal((await f.state()).usage, 0)
  await f.api.github.tick(Date.now() + 90000)
  const before = await f.claim()
  assert.deepEqual(numbers(before), [1, 101, 2, 3, 4])
  const reference = (await f.state()).jobs[0].checks
  assert.equal(reference.partial, true)
  assert.equal(reference.excluded.length, 96)
  f.remote.list = page.toReversed()
  const next = await analyze(f, 'synchronize')
  assert.deepEqual(next.heads, before.heads)
  assert.deepEqual((await f.state()).jobs[0].checks.selection, reference.selection)
  f.remote.list = Array.from({ length: 100 }, (_, i) => page[(i * 41 + 27) % 100])
  await f.complete(next)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  assert.match(f.checks.at(-1).output.summary, /lista parcial de PRs/)
  assert.equal((await f.state()).usage, 2)
})

async function fullPage(t, selection, store) {
  const f = await fixture(t, store)
  batch(f, 105)
  f.remote.list = f.prs.slice(0, 100)
  await f.action('settings', { selection: policy({ pinned: [101], excluded: [], ...selection }) })
  return f
}
const reads = (f, path) => f.calls.filter(([method, url]) => method === 'GET' && url.endsWith(path)).length

test('#46 · fixada fora da página conserva a vaga e o risco decide a vaga restante em qualquer ordem', async (t) => {
  const f = await fullPage(t, { excluded: [8] })
  // A #2 compartilha um arquivo, mas só a #99 elegível compartilha o evento.
  change(f, 1, 'src/1.js', 'src/shared.js')
  change(f, 2, 'src/shared.js')
  await index(f, oldBase, {
    'src/1.js': [['emit', 'pay.done', 4]],
    'src/99.js': [['listen', 'pay.done', 7]],
    'src/8.js': [['listen', 'pay.done', 2]],
  })
  const first = await analyze(f)
  assert.deepEqual(numbers(first), [1, 101, 99])
  const { checks } = (await f.state()).jobs[0]
  assert.equal(checks.partial, true)
  assert.equal(checks.selection.budget, 3)
  assert.equal(checks.selection.states, 8)
  assert.deepEqual(checks.selection.unavailable, [])
  assert.equal(detail(checks.selection, 101).decision, 'pinned')
  assert.equal(detail(checks.selection, 99).resources, 1)
  assert.equal(detail(checks.selection, 2).resources, 0)
  assert.equal(detail(checks.selection, 2).files, 1)
  assert.equal(detail(checks.selection, 8).decision, 'excluded')
  assert.equal(checks.excluded.length, 98)
  assert.equal(reads(f, '/pulls/101/files'), 0)
  assert.equal(reads(f, '/pulls/8/files'), 0)
  assert.equal(reads(f, '/pulls/102'), 0)
  const page = f.remote.list
  f.remote.list = page.toReversed()
  const next = await analyze(f, 'synchronize')
  const repeated = (await f.state()).jobs[0].checks
  assert.deepEqual(next.heads, first.heads)
  assert.deepEqual(repeated.selection, checks.selection)
  assert.equal(repeated.pool, checks.pool)
  // A #101 entra na página no lugar do alvo, sem mudar o conjunto efetivo.
  f.remote.list = f.prs.slice(1, 101)
  await f.complete(next)
  await f.drain()
  const latest = f.checks.at(-1)
  assert.equal(latest.conclusion, 'success')
  assert.match(latest.output.summary, /#101.*fixado pelo titular/i)
  assert.match(latest.output.summary, /lista parcial de PRs/i)
  assert.doesNotMatch(latest.output.summary, /pay\.done|Validar a correção/)
  assert.equal((await f.state()).usage, 2)
})

test('#46 · fixação externa prevalece sobre SHA repetido e não contorna o filtro de elegibilidade', async (t) => {
  const f = await fullPage(t, { budget: 5, pinned: [104, 103, 102, 101] })
  f.prs[100].head.sha = f.prs[1].head.sha
  f.prs[101].draft = true
  f.prs[102].head.repo.id = 999
  f.prs[103].base.ref = 'dev'
  const job = await analyze(f)
  assert.deepEqual(numbers(job), [1, 101, 3, 4, 5])
  const { selection, excluded } = (await f.state()).jobs[0].checks
  assert.equal(detail(selection, 2).decision, 'duplicate')
  assert.ok(excluded.includes(2))
  assert.deepEqual(selection.unavailable, [102, 103, 104])
  for (const number of [102, 103, 104]) {
    assert.equal(detail(selection, number), undefined)
    assert.equal(reads(f, '/pulls/' + number + '/files'), 0)
  }
  assert.equal(reads(f, '/pulls/105'), 0)
})

test('#46 · ausência confirmada ou PR fechado libera a vaga sem consultar arquivos ou repetir o alvo', async (t) => {
  const f = await fullPage(t, { budget: 5, pinned: [1, 101, 102, 999] })
  f.prs[100].state = 'closed'
  f.prs[101].head.sha = oldBase
  const job = await analyze(f)
  assert.deepEqual(numbers(job), [1, 2, 3, 4, 5])
  const { selection } = (await f.state()).jobs[0].checks
  assert.deepEqual(selection.unavailable, [101, 102, 999])
  assert.equal(detail(selection, 102)?.decision, 'base')
  assert.equal(reads(f, '/pulls/1'), 1)
  assert.ok(reads(f, '/pulls/999') > 0)
  assert.equal(reads(f, '/pulls/999/files'), 0)
  assert.equal((await f.state()).usage, 1)
})

test('#46 · falha transitória ao confirmar a fixação não vira vaga livre, Check ou consumo', async (t) => {
  const f = await fullPage(t, { budget: 2 })
  f.remote.pullStatus = { 101: 503 }
  await f.pull()
  await f.api.github.tick()
  assert.equal((await f.state()).usage, 0)
  assert.equal(f.checks.length, 0)
  assert.ok((await f.claim()).idle)
  delete f.remote.pullStatus
  await f.api.github.tick(Date.now() + 90000)
  const job = await f.claim()
  assert.deepEqual(numbers(job), [1, 101])
  assert.equal((await f.state()).usage, 1)
  assert.equal(reads(f, '/pulls/101/files'), 0)
})

test('#46 · troca de SHA fora da página durante a coleta cancela a seleção mesmo sem vaga automática', async (t) => {
  const f = await fullPage(t, { budget: 2 })
  const files = f.remote.files[1]
  Object.defineProperty(f.remote.files, 1, {
    configurable: true,
    get() {
      f.prs[100].head.sha = 'e'.repeat(40)
      delete f.remote.files[1]
      f.remote.files[1] = files
      return files
    },
  })
  await f.pull()
  await f.api.github.tick()
  assert.equal(f.checks.length, 0)
  assert.equal((await f.state()).usage, 0)
  await f.api.github.tick(Date.now() + 90000)
  const job = await f.claim()
  assert.deepEqual(numbers(job), [1, 101])
  assert.equal(job.heads[1].sha, 'e'.repeat(40))
  assert.equal((await f.state()).usage, 1)
})

async function invalidatePin(t, store) {
  const f = await fullPage(t, { budget: 2 }, store)
  const first = await analyze(f)
  assert.deepEqual(numbers(first), [1, 101])
  await f.complete(first)
  f.remote.duringSuccess = () => {
    f.prs[100].draft = true
  }
  await f.drain()
  const after = await f.claim()
  assert.deepEqual(numbers(after), [1, 2])
  assert.equal(f.checks.filter((c) => c.id === 100).at(-1).conclusion, 'action_required')
  assert.deepEqual((await f.state()).jobs[0].checks.selection.unavailable, [101])
  await f.complete(after)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  assert.equal((await f.state()).usage, 2)
}
test('#46 · perder elegibilidade fora da página durante o PATCH retira o Check e recompõe o grupo', (t) =>
  invalidatePin(t))
test('#46 · PostgreSQL também invalida a fixação externa durante a publicação', pgOnly, async (t) => {
  const { connect } = await isolatedPostgres(t)
  await invalidatePin(t, await connect())
})

test('#46 · lista de arquivos incompleta do alvo fica explícita na decisão de risco e na auditoria', async (t) => {
  const f = await fixture(t)
  batch(f)
  change(f, 1, ...Array.from({ length: 301 }, (_, i) => 'src/target-' + i + '.js'))
  change(f, 8, 'src/target-300.js')
  const job = await analyze(f)
  assert.deepEqual(numbers(job), [1, 2, 3, 4, 5])
  const { checks } = (await f.state()).jobs[0]
  assert.equal(checks.selection.targetPartial, true)
  assert.equal(detail(checks.selection, 8).files, 0)
  assert.equal(reads(f, '/pulls/1/files'), 3)
  assert.match(f.checks[0].output.summary, /arquivos do alvo.*parcial/i)
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#auditoria')
  assert.match(q('#view').textContent, /arquivos do alvo.*parcial/i)
})

test('#46 · o alvo e as quatro fixadas podem estar fora da página sem ampliar o orçamento da amostra', async (t) => {
  const f = await fullPage(t, { budget: 5, pinned: [105, 103, 102, 104] })
  f.remote.list = f.prs.slice(1, 101)
  change(f, 105, 'src/1.js')
  await f.action('settings', { coverage: { mode: 'pairs', limit: 8, seed: 1 } })
  await f.pull()
  await f.drain()
  const job = await f.runner('claim', { protocol: 1, coverage: 1 })
  assert.deepEqual(numbers(job), [1, 102, 103, 104, 105])
  assert.equal(job.coverage.initial.length, 8)
  assert.equal(job.coverage.initial.at(-1), 17) // alvo + #105
  const { checks } = (await f.state()).jobs[0]
  assert.equal(checks.excluded.length, 100)
  assert.equal(detail(checks.selection, 105).files, 1)
  assert.equal(f.calls.filter(([, path]) => path.endsWith('/files')).length, 5)
  for (const n of numbers(job)) assert.equal(reads(f, '/pulls/' + n), 2)
})

test('#46 · base divergente da fixada fora da página exige nova leitura antes do consumo', async (t) => {
  const f = await fullPage(t, { budget: 2 })
  f.prs[100].base.sha = newBase
  await f.pull()
  await f.api.github.tick()
  assert.equal(f.checks.length, 0)
  assert.equal((await f.state()).usage, 0)
  f.prs[100].base.sha = oldBase
  await f.api.github.tick(Date.now() + 90000)
  const job = await f.claim()
  assert.deepEqual(numbers(job), [1, 101])
  assert.equal(job.base, oldBase)
  assert.equal((await f.state()).usage, 1)
})
