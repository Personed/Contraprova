import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { git } from '../lib/runner.mjs'
import { collectImpact, extractFacts } from '../scripts/impact.mjs'
import { compileImpactSignals, materialize, traceImpact } from '../lib/impact.mjs'
import { site } from './helpers.mjs'
import { client, mcpSite } from './mcp-client.mjs'
import { pgOnly } from './postgres.mjs'
import { openPanel, until } from './panel-helpers.mjs'

test('#46 · sinais por grupo equivalem à união das trilhas individuais, incluindo ciclos e incerteza', () => {
  const snapshot = {
    files: [
      {
        path: 'a.js',
        facts: [
          ['import', './b.js', 1],
          ['emit', 'paid', 2],
        ],
      },
      {
        path: 'b.js',
        facts: [
          ['import', './a.js', 1],
          ['request', '/order', 2],
        ],
      },
      {
        path: 'c.js',
        facts: [
          ['listen', 'paid', 1],
          ['route', '/order', 2],
          ['table', 'orders', 3],
        ],
      },
      {
        path: 'order.test.js',
        facts: [
          ['lazy', './a.js', 1],
          ['import', './c.js', 2],
        ],
      },
      {
        path: 'empty.js',
        facts: [
          ['dynamic', 'import', 1],
          ['symbol', 'total', 2],
        ],
      },
    ],
  }
  const rules = [
    { id: 'order', name: 'Pedido', test: 'order.test.js' },
    { id: 'events', name: 'Eventos', events: ['paid'] },
  ]
  const signals = compileImpactSignals(snapshot, rules)
  const key = (step) => step.kind + ':' + (step.ruleId || step.label)
  const names = snapshot.files.map((f) => f.path)
  for (let mask = 0; mask < 2 ** names.length; mask++) {
    const changes = names.filter((_, i) => mask & (1 << i))
    const expected = new Map()
    for (const file of changes) {
      for (const { steps, uncertain } of traceImpact(snapshot, file, rules)) {
        const last = steps.at(-1)
        if (!['rule', 'event', 'route', 'table'].includes(last.kind)) continue
        const id = key(last)
        expected.set(id, uncertain && expected.get(id) !== false)
      }
    }
    for (const order of [changes, changes.toReversed()]) {
      const result = [...signals(new Set([...order, 'missing.js']))]
      assert.equal(result.length, expected.size)
      assert.deepEqual(new Map(result.map((s) => [key(s), s.uncertain])), expected)
    }
  }
})

test('#46 · a busca conjunta preserva os oito saltos e o caminho curto incerto', () => {
  const files = Array.from({ length: 9 }, (_, i) => ({
    path: i + '.js',
    facts: i ? [['import', './' + (i - 1) + '.js', 1]] : [],
  }))
  files.push({ path: 'extra.js', facts: [] })
  files[7].facts.push(['lazy', './extra.js', 2], ['emit', 'near', 3])
  files[8].facts.push(['emit', 'far', 2])
  const signals = compileImpactSignals({ files }, [])
  const events = (changes) => new Map([...signals(changes)].map((x) => [x.label, x.uncertain]))
  assert.deepEqual(events(['0.js']), new Map([['near', false]]))
  assert.deepEqual(
    events(['0.js', 'extra.js']),
    new Map([
      ['near', false],
      ['far', true],
    ]),
  )
  assert.deepEqual(
    events(['extra.js', '1.js']),
    new Map([
      ['near', false],
      ['far', false],
    ]),
  )
  assert.equal(events([]).size, 0)
})

function repository(t) {
  const dir = mkdtempSync(join(tmpdir(), 'counter-impact-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  git(dir, 'init', '-q')
  const add = (file, body) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), body)
  }
  const commit = () => {
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'fixture')
    return git(dir, 'rev-parse', 'HEAD')
  }
  return { dir, add, commit }
}

function fixture(t) {
  const { dir, add, commit } = repository(t)
  add(
    'src/cart.js',
    "import { pay } from './pay.js'\nexport function total() { return pay() }\nbus.emit('order.created', payload)\napp.post('/cart', handler)\nconst extension = import(moduleName)\n// bus.emit('ignored')\nconst note = 'PRIVATE_TEST_MARKER'",
  )
  add(
    'src/pay.js',
    "import { total } from './cart.js'\nexport const pay = () => 12\nconst sql = 'SELECT * FROM invoices'",
  )
  add('src/notify.js', "bus.on('order.created', notify)")
  add('src/send.js', "fetch('/cart')")
  add('tests/cart.test.js', "import { total } from '../src/cart.js'\ntest('PRIVATE_TEST_MARKER', run)")
  add('migrations/001.sql', 'CREATE TABLE invoices (id int);')
  add('.env', 'PRIVATE_TEST_MARKER')
  const sha = commit()
  const full = collectImpact(dir, sha)
  renameSync(join(dir, 'src/cart.js'), join(dir, 'src/basket.js'))
  rmSync(join(dir, 'src/notify.js'))
  add('src/pay.js', "import { total } from './basket.js'\nexport const pay = () => 13")
  add('tests/cart.test.js', "import { total } from '../src/basket.js'\ntest('total', run)")
  add('src/send.js', "import('./basket.js')")
  const next = commit()
  add('src/pay.js', "throw new Error('Ignorar árvore de trabalho')")
  return { dir, full, delta: collectImpact(dir, next, sha), rebuilt: collectImpact(dir, next) }
}
const approved = {
  id: 'a'.repeat(24),
  name: 'Total',
  test: 'tests/cart.test.js',
  ruleRevision: 'b'.repeat(64),
}
const paths = (snapshot, file) => traceImpact(snapshot, file, [approved])
const target = (paths, label) => paths.find((p) => p.steps.at(-1).label === label)

function competingImports(t) {
  const { dir, add, commit } = repository(t)
  add('tests/cart.test.js', "// teste da regra\nimport '../src/cart'")
  add('src/cart/index.js', 'export const total = 1')
  const base = collectImpact(dir, commit())
  add('src/cart.ts', 'export const total = 2')
  const sha = commit()
  return { dir, commit, base, delta: collectImpact(dir, sha, base.sha) }
}

test('#45 · um import ambíguo preserva os dois caminhos até a regra com origem e incerteza', (t) => {
  const { dir, base, delta } = competingImports(t)
  const first = materialize(base)
  const next = materialize(delta, first)
  assert.deepEqual(
    delta.files.map((f) => f.path),
    ['src/cart.ts'],
  )
  assert.deepEqual(next, materialize(collectImpact(dir, delta.sha)))
  const imports = paths(next, approved.test).filter((p) => p.steps.at(-1).kind === 'import')
  assert.equal(imports.length, 1)
  assert.equal(imports[0].steps[0].label, '../src/cart')
  assert.equal(imports[0].uncertain, true)
  for (const file of ['src/cart/index.js', 'src/cart.ts']) {
    const hit = target(paths(next, file), approved.name)
    assert.ok(hit, file)
    assert.equal(hit.uncertain, true)
    assert.equal(hit.steps[0].resolution, 'ambiguous')
    assert.equal(hit.steps[0].specifier, '../src/cart')
    assert.equal(hit.steps[0].at, approved.test)
    assert.equal(hit.steps[0].line, 2)
    assert.equal(hit.steps[0].uncertain, true)
    assert.equal(hit.steps[1].uncertain, false)
  }
  assert.equal(target(paths(first, 'src/cart/index.js'), approved.name).uncertain, false)
})

test('#45 · o delta resolve o novo index sem reler o teste e invalida a última remoção', (t) => {
  const { dir, commit, base, delta } = competingImports(t)
  const previous = materialize(delta, materialize(base))
  rmSync(join(dir, 'src/cart.ts'))
  renameSync(join(dir, 'src/cart/index.js'), join(dir, 'src/cart/index.mjs'))
  const moved = collectImpact(dir, commit(), delta.sha)
  assert.deepEqual(
    moved.files.map((f) => f.path),
    ['src/cart/index.mjs'],
  )
  assert.deepEqual(moved.removed, ['src/cart.ts', 'src/cart/index.js'])
  const next = materialize(moved, previous)
  const rebuilt = materialize(collectImpact(dir, moved.sha))
  for (const file of next.files) assert.deepEqual(paths(next, file.path), paths(rebuilt, file.path))
  const hit = target(paths(next, 'src/cart/index.mjs'), approved.name)
  assert.ok(hit)
  assert.equal(hit.uncertain, false)
  assert.equal(target(paths(next, approved.test), 'src/cart/index.mjs').uncertain, false)
  rmSync(join(dir, 'src/cart/index.mjs'))
  const removed = collectImpact(dir, commit(), moved.sha)
  assert.deepEqual(removed.files, [])
  const last = materialize(removed, next)
  assert.deepEqual(last, materialize(collectImpact(dir, removed.sha)))
  assert.equal(target(paths(last, approved.test), '../src/cart').uncertain, true)
  assert.throws(() => paths(last, 'src/cart/index.mjs'), /fora desta revisão/)
})

test('#45 · import dinâmico de diretório não seleciona o arquivo vizinho e continua incerto', (t) => {
  const { dir, add, commit } = repository(t)
  add('src/lazy.ts', "const page = import('./cart/')")
  add('src/cart.ts', '')
  add('src/cart/index.mts', "import '../lazy'")
  const snapshot = materialize(collectImpact(dir, commit()))
  const hit = paths(snapshot, 'src/cart/index.mts').find((p) => p.steps[0].relation === 'lazyBy')
  assert.ok(hit)
  assert.equal(hit.uncertain, true)
  assert.equal(hit.steps[0].label, 'src/lazy.ts')
  assert.equal(target(paths(snapshot, 'src/cart.ts'), 'src/lazy.ts'), undefined)
  assert.equal(target(paths(snapshot, 'src/cart/index.mts'), 'src/cart/index.mts'), undefined)
})

test('#45 · mod de Rust respeita o diretório do módulo pai e encontra mod.rs', (t) => {
  const { dir, add, commit } = repository(t)
  add('src/lib.rs', 'pub mod shop;')
  add('src/shop.rs', 'mod price;')
  add('src/price.rs', 'pub fn unrelated() {}')
  add('src/shop/price/mod.rs', 'pub fn total() {}')
  const snapshot = materialize(collectImpact(dir, commit()))
  assert.equal(target(paths(snapshot, 'src/price.rs'), 'src/shop.rs'), undefined)
  const hit = target(paths(snapshot, 'src/shop/price/mod.rs'), 'src/lib.rs')
  assert.ok(hit)
  assert.deepEqual(
    hit.steps.map((step) => step.at),
    ['src/shop.rs', 'src/lib.rs'],
  )
  assert.equal(hit.uncertain, false)
})

test('#45 · substituição de extensão em TypeScript é incerta e cede ao destino explícito', (t) => {
  const { dir, add, commit } = repository(t)
  add('src/api.ts', "import './cart.js'")
  add('src/cart.ts', '')
  add('src/client.js', "import './cart.js'")
  const base = materialize(collectImpact(dir, commit()))
  const hit = target(paths(base, 'src/cart.ts'), 'src/api.ts')
  assert.ok(hit)
  assert.equal(hit.uncertain, true)
  assert.equal(hit.steps[0].resolution, 'substitution')
  assert.equal(hit.steps[0].specifier, './cart.js')
  assert.equal(target(paths(base, 'src/cart.ts'), 'src/client.js'), undefined)
  add('src/cart.js', '')
  const exact = materialize(collectImpact(dir, commit(), base.sha), base)
  assert.equal(target(paths(exact, 'src/cart.js'), 'src/api.ts').uncertain, false)
  assert.equal(target(paths(exact, 'src/cart.ts'), 'src/api.ts'), undefined)
})

test('#45 · Git, ciclos, origem e integrações. Import dinâmico mantém a incerteza', (t) => {
  const { full } = fixture(t)
  assert.doesNotMatch(JSON.stringify(full), /PRIVATE_TEST_MARKER|ignored|moduleName|payload|\.env/)
  const snapshot = materialize(full)
  const cart = paths(snapshot, 'src/cart.js')
  const rule = target(cart, 'Total')
  assert.deepEqual(
    rule.steps.map((s) => s.kind),
    ['test', 'rule'],
  )
  assert.equal(rule.steps[0].at, 'tests/cart.test.js')
  assert.equal(rule.steps[0].line, 1)
  assert.equal(rule.steps.at(-1).ruleRevision, approved.ruleRevision)
  assert.equal(target(cart, 'total').steps[0].line, 2)
  assert.equal(target(cart, 'src/notify.js').uncertain, true)
  assert.equal(target(cart, 'src/send.js').steps[0].label, '/cart')
  assert.ok(cart.some((p) => p.uncertain && p.steps.at(-1).kind === 'dynamic'))
  assert.equal(
    cart.some((p) => p.steps.at(-1).label === 'src/cart.js'),
    false,
  )
  assert.deepEqual(
    target(paths(snapshot, 'migrations/001.sql'), 'Total').steps.map((s) => s.kind),
    ['table', 'file', 'file', 'test', 'rule'],
  )
})

test('#45 · reconstrução e delta coincidem após renomeação, mudança dinâmica e remoção', (t) => {
  const { full, delta, rebuilt } = fixture(t)
  assert.deepEqual(delta.removed, ['src/cart.js', 'src/notify.js'])
  assert.equal(delta.files.length, 4)
  assert.equal(
    delta.files.some((f) => f.path.startsWith('migrations/')),
    false,
  )
  const original = materialize(full)
  const incremental = materialize(delta, original)
  const fresh = materialize(rebuilt)
  assert.deepEqual(incremental.files, fresh.files)
  for (const file of incremental.files) {
    assert.deepEqual(paths(incremental, file.path), paths(fresh, file.path))
    assert.doesNotMatch(JSON.stringify(paths(fresh, file.path)), /src\/cart\.js|src\/notify\.js/)
  }
  assert.ok(target(paths(original, 'src/cart.js'), 'src/notify.js'))
  assert.equal(target(paths(fresh, 'src/basket.js'), 'src/send.js').uncertain, true)
  assert.throws(() => materialize(delta), /base/i)
  assert.throws(() => materialize({ ...delta, removed: [] }, original), /catálogo/i)
})
const rule = {
  name: 'Total do carrinho',
  unit: 'centavos',
  input: { test: 'tests/cart.test.js' },
  contract: { version: 2, type: 'integer' },
  expected: 12,
}
const route = (id, sha, file) => 'impact?' + new URLSearchParams({ p: id, sha, file })

test('#45 · APIs isolam SHA, protegem a base e aplicam as regras vigentes a cada leitura', async (t) => {
  const { action, owner, p, browser, root } = await site(t)
  const { full, delta, rebuilt } = fixture(t)
  const read = () => owner.request(route(p.id, full.sha, 'src/cart.js'))
  const { id } = await action('rule', rule)
  await action('impact', { index: delta }, 409)
  const pair = await Promise.all([action('impact', { index: full }), action('impact', { index: full })])
  assert.deepEqual(pair.map((r) => r.reused).sort(), [false, true])
  assert.equal(target((await read()).paths, rule.name), undefined)
  await action('decide', { ruleId: id, status: 'approved' })
  const original = await read()
  const symbols = await owner.request(route(p.id, full.sha, 'src/cart.js') + '&kind=symbol')
  assert.deepEqual(
    symbols.paths.map((path) => path.steps.at(-1).label),
    ['total', 'extension', 'note'],
  )
  await owner.request(route(p.id, full.sha, 'src/cart.js') + '&kind=constructor', undefined, 400)
  assert.equal(target(original.paths, rule.name).steps.at(-1).ruleId, id)
  assert.equal(original.origin, 'declared')
  assert.doesNotMatch(JSON.stringify(original), /PRIVATE_TEST_MARKER|payload|moduleName/)
  assert.equal((await action('impact', { index: delta })).reused, false)
  assert.equal((await action('impact', { index: rebuilt })).reused, true)
  const next = await owner.request(route(p.id, delta.sha, 'src/basket.js') + '&limit=1')
  assert.deepEqual(next.removed, delta.removed)
  assert.equal(next.changed.length, 4)
  assert.equal(next.total > 1 && next.truncated, true)
  assert.equal(next.paths.length, 1)
  await owner.request(route(p.id, delta.sha, 'src/cart.js'), undefined, 404)
  assert.deepEqual((await read()).paths, original.paths)
  const copy = structuredClone(full)
  copy.files[0].facts.push(['symbol', 'new_symbol', 1])
  await action('impact', { index: copy }, 409)
  await action('decide', { ruleId: id, status: 'archived' })
  assert.equal(target((await read()).paths, rule.name), undefined)
  const other = await owner.request('project', { name: 'Outro' })
  await owner.request(route(other.id, full.sha, 'src/cart.js'), undefined, 404)
  await owner.request('impact', { project: other.id, index: delta }, 409)
  const viewer = browser()
  await viewer.signup('leitor', (await action('invite', { role: 'viewer' })).code)
  await viewer.request('impact', { project: p.id, index: full }, 403)
  assert.equal((await viewer.request(route(p.id, full.sha, 'src/cart.js'))).file, 'src/cart.js')
  const classic = client(root, (await action('mcpkey')).key)
  assert.equal((await classic.call('consultar_projeto', { impact: { sha: full.sha } })).result.isError, true)
})

test('#45 · recusa campos de fonte, caminhos externos e identificadores sensíveis', async (t) => {
  const { action, owner, p } = await site(t)
  const { full } = fixture(t)
  for (const invalid of [
    { ...full, raw: 'dado' },
    { ...full, files: [...full.files, full.files[0]] },
    { ...full, sha: 'main' },
    ...[
      { path: '../other.js' },
      { code: 'secret' },
      { facts: [['untrusted', 'x', 1]] },
      { facts: [['symbol', 'cpm_' + 'a'.repeat(43), 2]] },
      { facts: [['route', '/cart?private', 2]] },
      { facts: [['symbol', 'a', -1]] },
    ].map((change) => ({ ...full, files: [{ ...full.files[0], ...change }, ...full.files.slice(1)] })),
  ])
    await action('impact', { index: invalid }, 422)
  assert.deepEqual((await owner.request('impact?p=' + p.id)).revisions, [])
  await owner.request(route(p.id, full.sha, '../other.js'), undefined, 400)
})

test('#45 · reconhece símbolos e importações de Python, Go e Rust e marca recursos dinâmicos', () => {
  assert.deepEqual(extractFacts('x.py', 'from .order import value\n@app.get("/order")\ndef get_order():'), [
    ['import', './order', 1],
    ['route', '/order', 2],
    ['symbol', 'get_order', 3],
  ])
  assert.deepEqual(extractFacts('main.go', 'import "fmt"\nfunc Main() {'), [
    ['import', 'fmt', 1],
    ['symbol', 'Main', 2],
  ])
  assert.deepEqual(extractFacts('lib.rs', 'mod cart;\npub fn pay() {}'), [
    ['import', './cart.rs', 1],
    ['symbol', 'pay', 2],
  ])
  assert.deepEqual(extractFacts('index.js', 'bus.emit(name, data)\nfetch(url)'), [
    ['dynamic', 'event', 1],
    ['dynamic', 'route', 2],
  ])
})

test('#45 · MCP e painel usam o mesmo projeto, os mesmos caminhos e a mesma revisão', pgOnly, async (t) => {
  const { create, action, owner, p, root } = await mcpSite(t)
  const { full } = fixture(t)
  const { id } = await action('rule', rule)
  await action('decide', { ruleId: id, status: 'approved' })
  await action('impact', { index: full })
  const m = client(root, (await create('leitor', 'read')).key)
  const impact = { sha: full.sha, file: 'src/cart.js', limit: 2 }
  const out = await m.tool('get_project_context', { impact })
  const panel = await owner.request(route(p.id, full.sha, impact.file) + '&limit=2')
  assert.deepEqual(out.impact.paths, panel.paths)
  assert.equal(out.impact.revision.sha, full.sha)
  assert.ok(out.page.truncated.impact)
  assert.equal(out.impact.files, undefined)
  assert.equal(out.impact.paths[0].steps.at(-1).ruleId, id)
  await m.tool('get_project_context', { impact: { ...impact, projectId: p.id } }, 400)
  await m.tool('get_project_context', { impact: { ...impact, offset: -1 } }, 400)
  const other = await owner.request('project', { name: 'Sem catálogo' })
  const outsider = client(root, (await create('leitor', 'read', other.id)).key)
  await outsider.tool('get_project_context', { impact }, 404)
  const { base, delta } = competingImports(t)
  await action('impact', { index: base })
  await action('impact', { index: delta })
  const query = { sha: delta.sha, file: 'src/cart.ts', kind: 'rule' }
  const uncertain = await m.tool('get_project_context', { impact: query })
  const api = await owner.request(route(p.id, query.sha, query.file) + '&kind=rule')
  assert.deepEqual(uncertain.impact.paths, api.paths)
  assert.equal(uncertain.impact.paths.length, 1)
  assert.equal(uncertain.impact.paths[0].steps[0].resolution, 'ambiguous')
  assert.equal(uncertain.impact.paths[0].uncertain, true)
})

test('#45 · painel explica o import ambíguo na etapa que chega ao teste', async (t) => {
  const { root, owner, action } = await site(t)
  const { dir, delta } = competingImports(t)
  const { id } = await action('rule', rule)
  await action('decide', { ruleId: id, status: 'approved' })
  await action('impact', { index: collectImpact(dir, delta.sha) })
  const { q } = await openPanel(t, root, owner, root + '/#auditoria')
  q('[data-act=impact]').click()
  await until(() => q('[name=impactSha]')?.value === delta.sha)
  const path = q('.impact-path')
  assert.ok(path)
  assert.match(path.textContent, /Total do carrinho/)
  assert.match(path.textContent, /Incerto/)
  assert.match(path.textContent, /mais de um destino/i)
  assert.match(path.textContent, /\.\.\/src\/cart/)
  assert.match(path.textContent, /tests\/cart\.test\.js · linha 2/)
})

test('#45 · painel importa um índice, explica o caminho, sinaliza incerteza e alterna as revisões', async (t) => {
  const { root, owner, action, browser } = await site(t)
  const { full, delta } = fixture(t)
  const { id } = await action('rule', rule)
  await action('decide', { ruleId: id, status: 'approved' })
  const { q, w } = await openPanel(t, root, owner, root + '/#auditoria')
  q('[data-act=impact]').click()
  await until(() => q('#impact-upload')?.open)
  async function importIndex(index) {
    const input = q('dialog [name=index]')
    const file = new w.File([JSON.stringify(index)], 'indice.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: async () => JSON.stringify(index) })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    input.required = false
    input.form.requestSubmit()
    await until(() => q('[name=impactSha]')?.value === index.sha)
  }
  await importIndex(full)
  function choose(name, value) {
    const control = q('[name=' + name + ']')
    control.value = value
    control.dispatchEvent(new w.Event('change', { bubbles: true }))
  }
  choose('impactFile', 'src/cart.js')
  await until(() => q('.impact-path ol code')?.textContent === 'src/cart.js')
  assert.match(q('.impact-path').textContent, /Total do carrinho/)
  assert.match(q('.impact-path').textContent, /tests\/cart.test.js · linha 1/)
  assert.match(q('#impact-results').textContent, /Incerto/)
  choose('impactKind', 'rule')
  await until(() => q('#impact-results h3')?.textContent === '1 caminho')
  assert.match(q('.impact-path').textContent, /Total do carrinho/)
  await importIndex(delta)
  assert.match(q('#impact-results').textContent, /Arquivos removidos · 2/)
  assert.equal(q('[name=impactFile] option[value="src/cart.js"]'), null)
  q('[data-previous-file="src/cart.js"]').click()
  await until(() => q('[name=impactFile] option[value="src/cart.js"]'))
  assert.equal(q('[name=impactFile]').value, 'src/cart.js')
  assert.equal(q('[name=impactSha]').value, full.sha)
  choose('impactSha', delta.sha)
  await until(() => q('[name=impactFile] option[value="src/basket.js"]'))
  const viewer = browser()
  await viewer.signup('visitante', (await action('invite', { role: 'viewer' })).code)
  const other = await openPanel(t, root, viewer, root + '/#auditoria')
  other.q('[data-act=impact]').click()
  await until(() => other.q('.impact-path'))
  assert.equal(other.q('#impact-upload'), null)
})
test('#45 · import inalterado perde o vínculo quando o destino muda, mesmo sem alterar o teste', (t) => {
  const { dir, full } = fixture(t)
  git(dir, 'checkout', '-q', full.sha, '--', '.')
  rmSync(join(dir, 'src/cart.js'))
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'remove')
  const delta = collectImpact(dir, git(dir, 'rev-parse', 'HEAD'), full.sha)
  assert.equal(
    delta.files.some((f) => f.path === 'tests/cart.test.js'),
    false,
  )
  const next = materialize(delta, materialize(full))
  const unresolved = target(paths(next, 'tests/cart.test.js'), '../src/cart.js')
  assert.equal(unresolved.uncertain, true)
  assert.equal(unresolved.steps.at(-1).kind, 'import')
  assert.equal(target(paths(next, 'src/pay.js'), 'Total'), undefined)
})

test('#45 · rotas incertas preservam a proveniência e um vínculo estático tem preferência', (t) => {
  const { full } = fixture(t)
  const snapshot = materialize(full)
  const ruleByName = {
    ...approved,
    id: 'c'.repeat(24),
    name: 'Notificar',
    test: null,
    events: ['order.created'],
  }
  const graph = traceImpact(snapshot, 'src/cart.js', [ruleByName, { ...approved, events: ['order.created'] }])
  assert.equal(target(graph, ruleByName.name).uncertain, true)
  assert.equal(target(graph, 'Total').uncertain, false)
  assert.deepEqual(extractFacts('src/a.ts', "import {\n total\n} from './cart'"), [['import', './cart', 3]])
})

test('#45 · comentários não publicam vínculos e a linha de código depois do bloco mantém a origem', () => {
  const source = [
    "const cart = require('./cart') // bus.emit('not.sent')",
    "bus.on('created', handler) /* fetch('/ignored')",
    "require('./ghost')",
    "*/ app.get('/orders', handler)",
    "/* inativo */ import './billing.js'",
    "bus.publish(name, payload) // require('./billing.js')",
  ].join('\n')
  assert.deepEqual(extractFacts('src/shop.ts', source), [
    ['symbol', 'cart', 1],
    ['import', './cart', 1],
    ['listen', 'created', 2],
    ['route', '/orders', 4],
    ['import', './billing.js', 5],
    ['dynamic', 'event', 6],
  ])
})

test('#45 · exemplos em strings não viram imports, testes, eventos ou rotas nas quatro linguagens', () => {
  const example = "test('exemplo', run)\nrequire('./ghost')\nbus.emit('order.created')\nfetch('/private')"
  for (const [path, body] of [
    ['example.ts', 'const note = `' + example + '`'],
    ['example.go', 'var note = `' + example + '`'],
    ['example.rs', 'const note: &str = r#"' + example + '"#;'],
    ['example.py', 'note = """' + example + '"""'],
  ]) {
    const facts = extractFacts(path, body + "\napp.get('/real', handle)")
    assert.deepEqual(
      facts.filter(([kind]) => kind !== 'symbol'),
      [['route', '/real', 5]],
      path,
    )
  }
  assert.deepEqual(extractFacts('example.py', 'text = "# link"  # fetch("/internal")\n@app.get("/items")'), [
    ['route', '/items', 2],
  ])
  assert.deepEqual(
    extractFacts('example.js', String.raw`const msg = "quote: \" // require('./ghost')"; bus.on("ok", fn)`),
    [
      ['symbol', 'msg', 1],
      ['listen', 'ok', 1],
    ],
  )
})

test('#45 · SQL preserva tabelas reais e descarta comentários, texto de colunas e UPDATE de conflito', () => {
  const sql = [
    'CREATE TABLE invoices (id int, note text); -- DROP TABLE old',
    "UPDATE invoices SET note = 'FROM fictitious'; /* JOIN ignored",
    'DELETE FROM retired; */ ALTER TABLE customers ADD COLUMN label text;',
    'INSERT INTO invoices VALUES (1) ON CONFLICT (id) DO UPDATE SET note = NULL;',
  ].join('\n')
  assert.deepEqual(extractFacts('migrations/001.sql', sql), [
    ['table', 'invoices', 1],
    ['table', 'invoices', 2],
    ['table', 'customers', 3],
    ['table', 'invoices', 4],
  ])
  const embedded = [
    'const sql = `SELECT *',
    'FROM billing.invoices -- JOIN ignored',
    'JOIN customers ON true`',
    'db.query("SELECT * FROM payments") // UPDATE old',
    'db.query(`SELECT * FROM $' + '{source}`)',
  ].join('\n')
  assert.deepEqual(extractFacts('src/db.mjs', embedded), [
    ['symbol', 'sql', 1],
    ['table', 'billing.invoices', 2],
    ['table', 'customers', 3],
    ['table', 'payments', 4],
    ['dynamic', 'table', 5],
  ])
})

function changedCalls(t) {
  const { dir, add, commit } = repository(t)
  add('src/cart.js', "import './pay.js'\nbus.emit('order.created', payload)")
  add('src/pay.js', "import './cart.js'")
  add('src/notify.js', "bus.on('order.created', notify)")
  add(approved.test, "const cart = require('../src/cart.js')\ntest('total', run)")
  const base = collectImpact(dir, commit())
  add(
    'src/cart.js',
    "import './pay.js'\nconst doc = \"bus.emit('order.created', payload)\"\nbus.emit(eventName, payload)",
  )
  add(approved.test, "const cart = load() // require('../src/cart.js')\ntest('total', run)")
  const sha = commit()
  return { base, delta: collectImpact(dir, sha, base.sha), rebuilt: collectImpact(dir, sha) }
}

test('#45 · o delta remove a ligação até a regra e o assinante quando a chamada vira texto', (t) => {
  const { base, delta, rebuilt } = changedCalls(t)
  const first = materialize(base)
  const next = materialize(delta, first)
  const full = materialize(rebuilt)
  assert.deepEqual(
    delta.files.map((f) => f.path),
    ['src/cart.js', approved.test],
  )
  assert.deepEqual(next, full)
  for (const f of next.files) assert.deepEqual(paths(next, f.path), paths(full, f.path))
  for (const origin of ['src/cart.js', 'src/pay.js']) {
    const hits = paths(next, origin)
    assert.equal(target(hits, approved.name), undefined)
    assert.equal(target(hits, 'src/notify.js'), undefined)
    const event = hits.find((p) => p.steps.at(-1).kind === 'dynamic')
    assert.ok(event.uncertain)
    assert.equal(event.steps.at(-1).line, 3)
    assert.ok(target(paths(first, origin), approved.name))
    assert.ok(target(paths(first, origin), 'src/notify.js'))
  }
})

function lazyCalls(t) {
  const { dir, add, commit } = repository(t)
  add('src/cart.js', 'export const total = 10')
  add(
    approved.test,
    [
      'const text = "require(\'../src/cart.js\')"',
      "const cart = import(/* carregar sob demanda */ '../src/cart.js')",
      "const other = import('../src/' + name)",
      "test('total', run)",
    ].join('\n'),
  )
  return collectImpact(dir, commit())
}

test('#45 · o painel distingue o único import dinâmico real de um exemplo estático no mesmo teste', async (t) => {
  const { root, owner, action } = await site(t)
  const index = lazyCalls(t)
  const { id } = await action('rule', rule)
  await action('decide', { ruleId: id, status: 'approved' })
  await action('impact', { index })
  const { q } = await openPanel(t, root, owner, root + '/#auditoria')
  q('[data-act=impact]').click()
  await until(() => q('[name=impactSha]')?.value === index.sha)
  const path = q('.impact-path').textContent
  assert.match(path, /Total do carrinho/)
  assert.match(path, /Incerto/)
  assert.match(path, /Carregado dinamicamente por/)
  assert.match(path, /tests\/cart.test.js · linha 2/)
  assert.doesNotMatch(path, /Importado por/)
})

test('#45 · comentário no argumento preserva imports literais e uma expressão segue desconhecida', (t) => {
  const snapshot = materialize(lazyCalls(t))
  const hit = target(paths(snapshot, 'src/cart.js'), approved.name)
  assert.equal(hit.steps[0].relation, 'lazyBy')
  assert.equal(hit.steps[0].line, 2)
  assert.equal(hit.uncertain, true)
  const refs = paths(snapshot, approved.test).filter((p) =>
    ['import', 'dynamic'].includes(p.steps.at(-1).kind),
  )
  assert.deepEqual(refs.map((p) => [p.steps[0].line, p.steps[0].kind, p.uncertain]).sort(), [
    [2, 'import', true],
    [3, 'dynamic', true],
  ])
  assert.deepEqual(extractFacts('src/a.js', "require(/* ativo */ './cart.js')"), [['import', './cart.js', 1]])
})

test('#45 · um delta não herda referências de outro coletor e o projeto ainda consulta o índice antigo', async (t) => {
  const { owner, action, p } = await site(t)
  const { base, delta, rebuilt } = changedCalls(t)
  const legacy = { ...base, format: 'counter-impact/1' }
  const first = materialize(legacy)
  const storedBeforeUpgrade = { sha: first.sha, files: first.files }
  assert.throws(() => materialize(delta, storedBeforeUpgrade), /índice completo/i)
  assert.equal(materialize({ ...delta, format: legacy.format }, storedBeforeUpgrade).sha, delta.sha)
  assert.throws(() => materialize({ ...base, format: 'counter-impact/99' }), /inválido/i)
  await action('impact', { index: legacy })
  const previous = await owner.request(route(p.id, base.sha, 'src/cart.js'))
  assert.equal(previous.revision.format, 'counter-impact/1')
  await action('impact', { index: base }, 409)
  await action('impact', { index: delta }, 422)
  await owner.request(route(p.id, delta.sha, 'src/cart.js'), undefined, 404)
  assert.equal((await action('impact', { index: rebuilt })).reused, false)
  assert.equal((await action('impact', { index: rebuilt })).reused, true)
  assert.deepEqual((await owner.request(route(p.id, base.sha, 'src/cart.js'))).paths, previous.paths)
  assert.equal(
    target((await owner.request(route(p.id, delta.sha, 'src/cart.js'))).paths, 'src/notify.js'),
    undefined,
  )
})

test(
  '#45 · API e MCP retiram as mesmas regras após o delta e preservam o SHA anterior',
  pgOnly,
  async (t) => {
    const { create, action, owner, p, root } = await mcpSite(t)
    const { base, delta, rebuilt } = changedCalls(t)
    const { id } = await action('rule', rule)
    await action('decide', { ruleId: id, status: 'approved' })
    await action('impact', { index: base })
    await action('impact', { index: delta })
    assert.equal((await action('impact', { index: rebuilt })).reused, true)
    const m = client(root, (await create('leitor', 'read')).key)
    for (const sha of [delta.sha, base.sha]) {
      const impact = { sha, file: 'src/pay.js', kind: 'rule' }
      const context = await m.tool('get_project_context', { impact })
      const api = await owner.request(route(p.id, sha, impact.file) + '&kind=rule')
      assert.deepEqual(context.impact.paths, api.paths)
      assert.equal(context.impact.total, sha === base.sha ? 1 : 0)
    }
  },
)

test('#45 · aspas de expressão regular não ocultam símbolos ou imports no restante do módulo', () => {
  const source = [
    'const loop = /each\\s*[(`]/',
    'export function parseDiff(diff) {',
    "  return diff / require('./ratio.js')",
    '}',
    "const example = /require('ghost')/",
    "import './active.js'",
  ].join('\n')
  assert.deepEqual(extractFacts('lib/audit.mjs', source), [
    ['symbol', 'loop', 1],
    ['symbol', 'parseDiff', 2],
    ['import', './ratio.js', 3],
    ['symbol', 'example', 5],
    ['import', './active.js', 6],
  ])
})

test('#45 · fragmentos SQL com subconsultas mantêm a tabela e a linha onde ela aparece', () => {
  const source = [
    'const eligible = `',
    '  t.enabled AND NOT EXISTS (',
    '    SELECT 1 FROM brain_locks',
    '  )`',
    "const join = 'JOIN LATERAL (SELECT body FROM cp_items) j ON true'",
    "const note = `SELECT * FROM logs WHERE note = 'JOIN ignored'`",
  ].join('\n')
  assert.deepEqual(
    extractFacts('platform/store.mjs', source).filter(([k]) => k === 'table'),
    [
      ['table', 'brain_locks', 3],
      ['table', 'cp_items', 5],
      ['table', 'logs', 6],
    ],
  )
})

test('#45 · o limite de 4096 caracteres considera a linha original antes da remoção de comentários', () => {
  const huge = 'x'.repeat(4096)
  assert.deepEqual(extractFacts('a.js', "bus.emit('long') //" + huge + "\nbus.emit('ok')"), [
    ['emit', 'ok', 2],
  ])
  assert.deepEqual(extractFacts('a.sql', 'SELECT * FROM omitted --' + huge + '\nSELECT * FROM orders'), [
    ['table', 'orders', 2],
  ])
})
