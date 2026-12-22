import { test } from 'node:test'
import assert from 'node:assert/strict'
import { site, rule, sample } from './helpers.mjs'
import { catalog, format } from '../lib/impact.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { client, mcpSite } from './mcp-client.mjs'
import { pgOnly } from './postgres.mjs'
import { contractOf } from '../platform/evidence.mjs'

const ref = (c) => c.repeat(40)
const sha = ref('b'),
  file = 'ledger.js',
  spec = 'ledger.test.js'
const source = (path, facts = [], blob = ref('f')) => ({ path, blob, facts })
const files = [source(file), source(spec, [['import', './' + file, 1]])]
async function index(f, items = files, revision = sha, base = null, removed = [], all = items) {
  await f.action('impact', {
    index: { format, sha: revision, base, files: items, removed, catalog: catalog(all) },
  })
}
async function approve(f, name = 'Saldo', path = spec) {
  const r = await f.action('rule', { ...rule, name, input: { test: path, private: 'ENTRADA_PRIVADA' } })
  return f.action('decide', { ruleId: r.id, status: 'approved' })
}
function get(f, params = {}, status = 200) {
  return f.owner.request(
    'memory?' + new URLSearchParams({ p: f.p.id, sha, file, ...params }),
    undefined,
    status,
  )
}
async function worker(f) {
  const { key } = await f.action('key')
  const runner = (api, b) => f.owner.request('runner/' + api, b, 200, { authorization: 'Bearer ' + key })
  return async (r, correct = false, from = ref('a'), to = correct ? ref('c') : sha) => {
    await f.action('job', { ruleId: r.id, base: from, heads: [{ sha: to }] })
    const j = await runner('claim', { protocol: 1 })
    const report = {
      format: 'counter/1',
      rule: r.name,
      unit: r.unit,
      branches: ['A'],
      expected: r.expected,
      commits: [from, to],
      parents: [correct ? sha : from],
      adapter: 'd'.repeat(64),
      repeat: 2,
      rows: [
        { mask: 0, value: r.expected },
        { mask: 1, value: correct ? r.expected : 2500 },
      ],
    }
    await runner('complete', { id: j.id, lease: j.lease, reports: [report] })
    return (await f.state()).runs.find((x) => x.job === j.id)
  }
}
async function setup(t, factory = site) {
  const f = await factory(t)
  await index(f)
  const measure = await worker(f)
  const r = await approve(f)
  const failure = await measure(r)
  const [issue] = (await f.state()).analysis
  return { f, measure, r, failure, issue }
}
async function resolve(f, issue, proof) {
  return f.action('regression', {
    action: 'resolve',
    issueId: issue.id,
    lastRun: issue.lastRun,
    runId: proof.id,
  })
}

test('#57 · falha, correção e reincidência usam apenas a ocorrência atual e as fontes do projeto', async (t) => {
  const { f, measure, r, failure, issue } = await setup(t)
  const baseline = await get(f, { history: false })
  assert.equal(baseline.items[0].kind, 'hypothesis')
  assert.equal(baseline.items[0].evidence, undefined)
  const first = await get(f)
  assert.equal(first.format, 'counter/review-memory/1')
  assert.equal(first.items[0].kind, 'fact')
  assert.equal(first.items[0].ruleRevision, contractOf(r))
  assert.equal(first.items[0].source.sha, sha)
  assert.equal(first.items[0].source.file, file)
  assert.equal(first.items[0].evidence.failure.runId, failure.id)
  assert.equal(first.items[0].evidence.caseRevision, issue.sequence)
  assert.equal(first.items[0].evidence.status, 'open')
  const fixed = await measure(r, true)
  await resolve(f, issue, fixed)
  const after = await get(f)
  const { proof } = after.items[0].evidence
  assert.equal(proof.reviewPath, '/#execucoes/' + f.p.id + '/' + fixed.id)
  assert.equal(proof.runRevision, fixed.started)
  assert.doesNotMatch(JSON.stringify(after), /ENTRADA_PRIVADA|receipt|encrypted|2500|adapter|workerHash/)
  const returned = await measure(r, false, ref('c'), ref('d'))
  const next = await get(f)
  assert.equal(next.items[0].evidence.failure.runId, returned.id)
  assert.equal(next.items[0].evidence.status, 'open')
  assert.ok(!JSON.stringify(next).includes(fixed.id))
  await f.api.store.tx(async (db) => {
    const job = await db.get('job', f.p.id, returned.job)
    await db.put('job', f.p.id, returned.job, { ...job, invalidated: new Date().toISOString() })
  })
  assert.deepEqual((await get(f)).items, baseline.items)
})

test('#57 · importação é hipótese e não sobrevive a mudança de escopo, remoção ou arquivamento', async (t) => {
  const f = await site(t)
  await index(f)
  const r = await approve(f)
  const run = await f.action('import', { ruleId: r.id, report: { ...sample(), rule: r.name } })
  const [hint] = (await get(f)).items
  assert.equal(hint.kind, 'hypothesis')
  assert.equal(hint.evidence.failure.runId, run.id)
  await index(f, [], ref('c'), sha, [spec], [files[0]])
  assert.deepEqual((await get(f, { sha: ref('c') })).items, [])
  await get(f, { file: spec, sha: ref('c') }, 404)
  await f.action('settings', { spec: 'Outra política' })
  assert.equal((await get(f)).items[0].evidence, undefined)
  await f.action('decide', { ruleId: r.id, status: 'archived' })
  assert.deepEqual((await get(f)).items, [])
})

test('#57 · teste alterado não herda o veredito e um vínculo incerto continua como hipótese', async (t) => {
  const { f } = await setup(t)
  const changed = source(spec, files[1].facts, ref('d'))
  await index(f, [changed], ref('c'), sha, [], [files[0], changed])
  const [item] = (await get(f, { sha: ref('c') })).items
  assert.equal(item.kind, 'hypothesis')
  assert.equal(item.evidence, undefined)
  const lazy = source('slow.test.js', [['lazy', './' + file, 1]], ref('a'))
  await index(f, [lazy], ref('d'), sha, [], [...files, lazy])
  const r = await approve(f, 'Assíncrono', lazy.path)
  const measure = await worker(f)
  await measure(r, false, ref('a'), ref('d'))
  const uncertain = (await get(f, { sha: ref('d') })).items.find((x) => x.ruleId === r.id)
  assert.equal(uncertain.source.uncertain, true)
  assert.equal(uncertain.kind, 'hypothesis')
  assert.ok(uncertain.evidence.failure.runId)
})

test('#57 · revisões e organizações distintas não compartilham sugestões nem identificadores', async (t) => {
  const { f } = await setup(t)
  const other = await f.owner.request('project', { name: f.p.name })
  await get(f, { p: other.id }, 404)
  const user = f.browser()
  await user.signup('visitante')
  await user.request('memory?' + new URLSearchParams({ p: f.p.id, sha, file }), undefined, 404)
  for (const params of [
    { limit: 0 },
    { limit: 26 },
    { history: 'talvez' },
    { file: '../fora.js' },
    { sha: 'parcial' },
    { workspaceId: 'outra' },
  ])
    await get(f, params, 400)
  await f.api.store.tx((db) => db.put('project', 'colisao', f.p.id, { ...f.p, w: 'colisao' }))
  await get(f, {}, 404)
})

test('#57 · painel identifica a fonte da memória, separa fatos e escapa os nomes das regras', async (t) => {
  const { f } = await setup(t)
  await approve(f, '<img src=x> hipótese')
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#auditoria')
  q('[data-act=impact]').click()
  await until(() => q('[data-memory]'))
  q('[data-memory]').click()
  await until(() => q('#review-memory a'))
  const block = q('#review-memory')
  assert.match(block.textContent, /Fato verificado/)
  assert.match(block.textContent, /Hipótese/)
  assert.match(block.textContent, /ledger\.js/)
  assert.equal(block.querySelector('img'), null)
  assert.ok(
    block
      .querySelector('a')
      .getAttribute('href')
      .startsWith('/#execucoes/' + f.p.id + '/'),
  )
})

test(
  '#57 · Brain e painel partilham fontes, eliminam decisões substituídas e isolam organizações',
  pgOnly,
  async (t) => {
    const { f, r, issue, failure } = await setup(t, mcpSite)
    const read = client(f.root, (await f.create('leitor', 'read')).key)
    const write = client(f.root, (await f.create('autora')).key)
    const query = { memory: { sha, file } }
    const proof = {
      ruleId: r.id,
      ruleRevision: contractOf(r),
      caseId: issue.id,
      caseRevision: issue.sequence,
      runId: failure.id,
      runRevision: failure.started,
    }
    const d = await write.tool('register_decision', { key: '1', text: 'Manter a política antiga', proof })
    const current = async () => read.tool('get_project_context', query)
    const first = await current()
    assert.deepEqual(first.memory, await get(f))
    assert.equal(first.memory.items[0].evidence.decisions[0].proofId, d.proofId)
    const replacement = await write.tool('register_decision', {
      key: '2',
      text: 'Usar uma chave única',
      supersedes: d.id,
    })
    assert.doesNotMatch(JSON.stringify(await current()), /política antiga|chave única|ENTRADA_PRIVADA/)
    await write.tool('link_proof', {
      key: '3',
      decisionId: replacement.id,
      revision: replacement.revision,
      proof,
    })
    await f.admin.query(
      "INSERT INTO brain_decisions(workspace_id,project_id,id,author,revision,content) VALUES ('outra',$1,$2,'intruso',1,'FORA_DO_ESCOPO')",
      [f.p.id, replacement.id],
    )
    await f.admin.query(
      "INSERT INTO brain_proofs(workspace_id,project_id,id,author,decision_id,run_id,run_revision,rule_id,rule_revision,case_id,case_revision) SELECT 'outra',project_id,id,author,decision_id,run_id,run_revision,rule_id,rule_revision,case_id,case_revision FROM brain_proofs WHERE workspace_id=$1 AND project_id=$2 AND decision_id=$3",
      [f.p.w, f.p.id, replacement.id],
    )
    const second = await current()
    assert.equal(second.memory.items[0].evidence.decisions[0].text, 'Usar uma chave única')
    assert.doesNotMatch(JSON.stringify(second), /política antiga|ENTRADA_PRIVADA|FORA_DO_ESCOPO/)
    for (const args of [
      { memory: { sha, file, projectId: f.p.id } },
      { memory: { sha, file, history: 'false' } },
      { ...query, text: 'qualquer' },
    ])
      await read.tool('get_project_context', args, 400)
    await f.action('decide', { ruleId: r.id, status: 'archived' })
    assert.deepEqual((await current()).memory.items, [])
  },
)
test('#57 · decisão sem regressão só aparece com a prova vigente e revisão compatível', pgOnly, async (t) => {
  const f = await mcpSite(t)
  await index(f)
  const measure = await worker(f)
  const r = await approve(f)
  const pass = await measure(r, true)
  const write = client(f.root, (await f.create('coordenador')).key)
  const proof = { ruleId: r.id, ruleRevision: contractOf(r), runId: pass.id, runRevision: pass.started }
  await write.tool('register_decision', { key: '1', text: 'Critério da equipe', proof })
  const first = (await get(f)).items[0]
  assert.equal(first.evidence.proof.runId, pass.id)
  assert.equal(first.evidence.decisions[0].kind, 'hypothesis')
  assert.equal(first.evidence.decisions[0].text, 'Critério da equipe')
  await f.api.store.tx((db) => db.remove('run', f.p.id, pass.id))
  assert.equal((await get(f)).items[0].evidence, undefined)
})

// Arquivo, três candidatas à mesma distância, rótulo da revisão e falha anterior.
// Frete mudou de problema. Moeda não tem histórico. O rótulo não entra no índice.
const corpus = [
  ['saldo', 'Ajuste', 'Débito', 'Estorno', 'Débito', 'Débito'],
  ['assinatura', 'Cancelamento', 'Plano', 'Renovação', 'Renovação', 'Renovação'],
  ['estoque', 'Baixa', 'Compra', 'Reserva', 'Baixa', 'Baixa'],
  ['rota', 'Destino', 'Origem', 'Parada', 'Parada', 'Parada'],
  ['pedido', 'Envio', 'Entrega', 'Rastreio', 'Envio', 'Envio'],
  ['acesso', 'Convite', 'Papel', 'Revogação', 'Papel', 'Papel'],
  ['frete', 'Bairro', 'Distância', 'Taxa', 'Bairro', 'Taxa'],
  ['moeda', 'Câmbio', 'Cotação', 'Tarifa', 'Cotação', null],
]
test('#57 · corpus rotulado compara acerto no primeiro lugar e posição recíproca com e sem histórico', async (t) => {
  const f = await site(t)
  const execute = await worker(f)
  const graph = []
  for (const [part, a, b, c, , prior] of corpus) {
    const path = part + '.js'
    graph.push(source(path))
    for (const [i, name] of [a, b, c].entries()) {
      const testFile = part + i + '.test.js'
      graph.push(source(testFile, [['import', './' + path, 1]]))
      const r = await approve(f, name, testFile)
      if (name === prior) await execute(r)
    }
  }
  await index(f, graph)
  for (const history of [false, true]) {
    const ranks = []
    for (const [part, , , , label] of corpus) {
      const all = await get(f, { file: part + '.js', history })
      assert.equal(all.items.length, 3)
      const page = await get(f, { file: part + '.js', history, limit: 1 })
      assert.equal(page.truncated, true)
      assert.deepEqual(page.items, all.items.slice(0, 1))
      const rank = all.items.findIndex((item) => item.name === label) + 1
      assert.ok(rank > 0)
      ranks.push(rank)
    }
    const hits = ranks.filter((n) => n === 1).length
    const mrr = ranks.reduce((sum, n) => sum + 1 / n, 0) / ranks.length
    t.diagnostic(JSON.stringify({ history, ranks, hits, total: ranks.length, mrr: +mrr.toFixed(3) }))
    assert.equal(hits, history ? 6 : 2)
    assert.equal(+mrr.toFixed(3), history ? 0.875 : 0.583)
  }
})
