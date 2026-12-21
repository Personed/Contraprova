import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectFolder, validOrigin } from '../lib/discovery.mjs'
import { createRule } from '../platform/projects.mjs'
import { pgOnly, isolatedPostgres } from './postgres.mjs'
import { site } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'

function file(path, text, root = 'pasta-local') {
  return { webkitRelativePath: root + '/' + path, size: Buffer.byteLength(text), text: async () => text }
}
const manifest = file(
  'package.json',
  '{"scripts":{"preinstall":"globalThis.executou=true","test":"private"}}',
)
const js = file('tests/total.test.ts', 'test("sigiloso", () => {\n  expect(total(2)).toBe(1200)\n})')
const mono = [
  manifest,
  js,
  file('apps/pay/pyproject.toml', '[project]\nname = "pay"'),
  file('apps/pay/test_value.py', 'def test_value():\n    assert total(2) == 35'),
  file('api/go.mod', 'module local/api'),
  file('api/health_test.go', 'func TestHealthy(t *testing.T) {\n if ready() != true { t.Fatal() }\n}'),
  file('lib/Cargo.toml', '[package]\nname = "local"'),
  file('lib/tests/total.rs', '#[test]\nfn check() {\n  assert_eq!(total(4), 42);\n}'),
]

test('#44 · monorepo usa a raiz mais próxima, com origem estável e sem executar ou copiar código', async () => {
  const a = await inspectFolder(mono)
  const b = await inspectFolder(mono.toReversed())
  assert.deepEqual(a, b)
  assert.deepEqual(a.notices, [])
  assert.deepEqual(
    a.suggestions.map(({ origin, rule }) => [
      origin.runtime,
      origin.manifest,
      origin.line,
      rule.contract.type,
      rule.expected,
    ]),
    [
      ['go', 'api/go.mod', 2, 'boolean', true],
      ['python', 'apps/pay/pyproject.toml', 2, 'integer', 35],
      ['rust', 'lib/Cargo.toml', 3, 'integer', 42],
      ['node', 'package.json', 2, 'integer', 1200],
    ],
  )
  for (const { origin, rule, budget, reason } of a.suggestions) {
    assert.ok(validOrigin(origin))
    assert.equal(rule.input.test, origin.test)
    assert.ok(budget && reason)
  }
  assert.equal(globalThis.executou, undefined)
  assert.doesNotMatch(JSON.stringify(a), /sigiloso|private|executou|pasta-local|total\(2\)/)
})
test('#44 · sinaliza conflitos e linguagem desconhecida sem escolher um adaptador por engano', async () => {
  for (const files of [
    [manifest, file('go.mod', 'module example'), js],
    [manifest, file('test_cart.py', 'assert cart() == 3')],
    [manifest, file('tests/total.test.js', 'assert.equal(total(), 4)\nassert.equal(total(), 5)')],
    [file('package.json', '{invalido'), js],
    [manifest, file('nested/go.mod', 'module api'), file('nested/a.spec.js', 'expect(a()).toBe(3)')],
  ]) {
    const result = await inspectFolder(files)
    assert.equal(result.suggestions.length, 0)
    assert.match(result.notices.join(' '), /conflito|inválido|incompatível/i)
  }
  for (const files of [[file('pom.xml', 'private'), file('AppTest.java', 'secret')], [js], []]) {
    const result = await inspectFolder(files)
    assert.equal(result.suggestions.length, 0)
    assert.match(result.notices.join(' '), /reconhecido|manifesto/i)
  }
})
test('#44 · descarta segredos e dependências antes da leitura, limita custo e sanitiza erros', async () => {
  const ignored = [
    '.env',
    '.git/hooks/check.test.js',
    'node_modules/p/package.json',
    'build/other.test.js',
    'vendor/a_test.go',
    '../x.test.js',
    'x/../../test_x.py',
    '/outside.test.ts',
    'C:\\outside.test.js',
    'secret.pem',
    'nested/<img>.spec.ts',
    'src/app.js',
  ]
  let touched = 0
  const traps = ignored.map((path) => ({
    ...file(path, ''),
    text: () => {
      touched++
      throw Error('arquivo privado')
    },
  }))
  const result = await inspectFolder([manifest, js, ...traps])
  assert.equal(touched, 0)
  assert.equal(result.suggestions.length, 1)
  assert.doesNotMatch(JSON.stringify(result), /privado|outside|<img>|secret|\.env/)
  await assert.rejects(inspectFolder([manifest, { ...js, size: 200_000 }]), /limite/i)
  await assert.rejects(
    inspectFolder([
      manifest,
      {
        ...js,
        text: async () => {
          throw Error('secret')
        },
      },
    ]),
    /ler a pasta/i,
  )
  await assert.rejects(inspectFolder([manifest, js, js]), /duplicado/i)
  await assert.rejects(inspectFolder([manifest, file('tests/ok.test.ts', 'test', 'outra-pasta')]), /pasta/i)
})
test('#44 · exemplos em comentários e textos multilinha não geram um contrato', async () => {
  const result = await inspectFolder([
    manifest,
    file('comment.test.ts', '/*\nexpect(p95Ms).toBeLessThanOrEqual(1)\n*/'),
    file('sample.test.js', 'const example = `\nassert.equal(cart(), 42)\n`'),
    file('api/pytest.ini', '[pytest]'),
    file('api/test_cart.py', '"""\nassert cart() == 42\n"""\nassert cart() == 3'),
  ])
  assert.equal(result.suggestions.length, 1)
  assert.equal(result.suggestions[0].origin.line, 4)
  assert.equal(result.suggestions[0].rule.expected, 3)
})
test('#44 · ignora asserções de auxiliares e preserva a intenção do conjunto de testes', async () => {
  const result = await inspectFolder([
    manifest,
    file('test/helpers.mjs', 'export function check() {\n  assert.equal(valid(), false)\n}'),
    file(
      'test/panel.mjs',
      'test("painel", () => {\n  assert.equal(valid(), false)\n})\ntest("salvar", save)',
    ),
    file('test/value.test.mjs', 'assert.equal(ready(), true)\nassert.ok(saved)'),
    file('api/pytest.ini', '[pytest]'),
    file('api/tests/util.py', 'def check():\n    assert valid() == False'),
    file('api/tests/cost.py', 'def test_cost():\n    assert cost() == 3'),
  ])
  assert.deepEqual(result.notices, [])
  assert.deepEqual(
    result.suggestions.map(({ origin, rule }) => [origin.test, origin.kind, rule.expected]),
    [
      ['api/tests/cost.py', 'equals', 3],
      ['test/panel.mjs', 'pass', true],
      ['test/value.test.mjs', 'pass', true],
    ],
  )
})
test('#44 · orçamento de p95 exige limite explícito em ms e a máquina real na prévia', async () => {
  const tests = [
    file('a.test.js', 'expect(p95Ms).toBeLessThanOrEqual(120)'),
    file('b.test.js', 'test("timeout 99 ms", () => {\n  expect(cart()).toBeTruthy()\n})'),
  ]
  const {
    suggestions: [perf, pass],
  } = await inspectFolder([manifest, ...tests])
  assert.equal(perf.rule.contract.type, 'performance')
  assert.equal(perf.rule.expected.budgetMs, 120)
  assert.equal(perf.rule.expected.percentile, 95)
  assert.equal(perf.rule.expected.environment.machine, '')
  assert.match(perf.budget, /120 ms/)
  assert.equal(pass.rule.contract.type, 'boolean')
  assert.equal(pass.rule.expected, true)
  assert.match(pass.budget, /0 falhas/)
})

const suggestion = async () => {
  const {
    suggestions: [{ origin, rule }],
  } = await inspectFolder([manifest, js])
  return { ...rule, discovery: origin }
}
test('#44 · dois envios e uma nova leitura reutilizam a regra editada, somente no projeto atual', async (t) => {
  const { state, action, p, owner } = await site(t)
  const proposed = await suggestion()
  const edited = { ...proposed, expected: 1300, name: 'Faturamento' }
  const [a, b] = await Promise.all([action('rule', edited), action('rule', edited)])
  assert.equal(a.id, b.id)
  assert.equal(a.status, 'draft')
  assert.deepEqual(a.discovery, proposed.discovery)
  const again = await action('rule', proposed)
  assert.equal(again.id, a.id)
  assert.equal(again.reused, true)
  assert.equal(again.expected, 1300)
  await action('decide', { ruleId: a.id, status: 'approved' })
  assert.equal((await action('rule', proposed)).id, a.id)
  assert.equal((await state()).rules.length, 1)
  const other = await owner.request('project', { name: 'Outro' })
  const copy = await owner.request('rule', { project: other.id, ...proposed })
  assert.notEqual(copy.id, a.id)
  assert.notEqual(p.id, other.id)
  for (const change of [
    { runtime: 'go' },
    { manifest: '../package.json' },
    { test: 'secret.txt' },
    { line: -1 },
    { script: 'secret' },
  ])
    await action('rule', { ...proposed, discovery: { ...proposed.discovery, ...change } }, 422)
})
test('#44 · recusa mantém a proteção e apenas o titular pode aprovar uma substituição atual', async (t) => {
  const { root, p, owner, action, state, browser } = await site(t)
  const proposed = await suggestion()
  const first = await action('rule', { ...proposed, discovery: undefined, expected: 1000 })
  await action('decide', { ruleId: first.id, status: 'approved' })
  const draftInput = { ...proposed, supersedes: first.id }
  const { code } = await action('invite', { role: 'editor' })
  const editor = browser()
  await editor.signup('revisor', code)
  const post = (endpoint, body, status = 200) => editor.request(endpoint, { ...body, project: p.id }, status)
  const draft = await post('rule', draftInput)
  assert.equal(draft.status, 'draft')
  assert.equal(draft.supersedes, first.id)
  await action('rule', proposed, 409)
  await post('decide', { ruleId: draft.id, status: 'approved' }, 403)
  await action('decide', { ruleId: draft.id, status: 'approved' }, 409)
  await action('decide', { ruleId: draft.id, status: 'archived' })
  assert.equal((await state()).rules.find((r) => r.id === first.id).status, 'approved')
  assert.equal((await action('rule', draftInput)).id, draft.id)
  const second = await action('rule', { ...draftInput, expected: 1500 })
  assert.notEqual(second.id, draft.id)
  const other = await action('rule', {
    ...draftInput,
    discovery: { ...proposed.discovery, test: 'tests/other.test.ts' },
    expected: 1600,
  })
  const { revision: impact } = await owner.request('rule-impact?p=' + p.id + '&ruleId=' + first.id)
  await action('decide', { ruleId: second.id, status: 'approved', impact })
  await action('decide', { ruleId: other.id, status: 'approved', impact }, 409)
  const rules = (await state()).rules
  assert.equal(rules.find((r) => r.id === first.id).replacedBy, second.id)
  assert.deepEqual(
    rules.filter((r) => r.status === 'approved').map((r) => r.id),
    [second.id],
  )
  await action('rule', { ...draftInput, expected: 888 }, 409)
  const viewer = browser()
  await viewer.signup('leitor', (await action('invite', { role: 'viewer' })).code)
  await viewer.request('rule', { project: p.id, ...proposed }, 403)
  const { q } = await openPanel(t, root, viewer, root + '/#regras')
  assert.equal(q('[data-act="discover"]'), null)
})

test('#44 · dois processos em PostgreSQL gravam uma única proposta', pgOnly, async (t) => {
  const { connect } = await isolatedPostgres(t)
  const first = await connect(),
    second = await connect()
  const { p, state } = await site(t, { store: { tx: first.tx, close: async () => {} } })
  const proposed = await suggestion()
  const results = await Promise.all(
    [first, second].map((store) => store.tx((db) => createRule(db, p, 'titular', proposed))),
  )
  assert.equal(results[0].id, results[1].id)
  assert.equal(results.filter((r) => r.reused).length, 1)
  assert.equal((await state()).rules.length, 1)
})

test('#44 · prévia fica no navegador, descarte não grava e repetir não duplica nem substitui a proteção', async (t) => {
  const { root, owner, action, state } = await site(t)
  const original = await action('rule', {
    name: 'Total original',
    expected: 1000,
    unit: 'centavos',
    input: { total: 1 },
  })
  await action('decide', { ruleId: original.id, status: 'approved' })
  const posts = []
  const { w, q } = await openPanel(t, root, owner, root + '/#regras', (w) => {
    const call = w.fetch
    w.fetch = (path, opts) => {
      if (opts.method === 'POST') posts.push([path, JSON.parse(opts.body)])
      return call(path, opts)
    }
  })
  async function inspect() {
    q('[data-act="discover"]').click()
    const input = q('#test-folder')
    Object.defineProperty(input, 'files', { value: mono })
    input.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => q('[data-candidate="3"]'))
    assert.match(q('#scan-status').textContent, /4 sugestões/)
    assert.doesNotMatch(q('dialog').textContent, /sigiloso|private|executou|pasta-local/)
    q('[data-candidate="3"]').click()
    assert.match(q('.test-origin').textContent, /Node.js/)
    assert.match(q('.test-origin').textContent, /tests\/total.test.ts · linha 2/)
    const form = q('dialog form')
    assert.equal(form.elements.expected.value, '1200')
    assert.equal(form.elements.measurementType.value, 'integer')
    assert.equal(form.elements.supersedes.value, '')
    return form
  }
  await inspect()
  q('dialog .card [data-act="close"]').click()
  await until(() => !q('dialog').open)
  assert.deepEqual(posts, [])
  assert.equal((await state()).rules.length, 1)
  const form = await inspect()
  form.elements.expected.value = '1250'
  form.elements.expected.dispatchEvent(new w.Event('input', { bubbles: true }))
  assert.match(q('#preview').textContent, /1\.250/)
  form.elements.supersedes.value = original.id
  form.requestSubmit()
  await until(() => q('#rule-detail .test-origin'))
  assert.equal(posts.length, 1)
  assert.equal(posts[0][0], '/api/rule')
  assert.equal(posts[0][1].supersedes, original.id)
  assert.doesNotMatch(JSON.stringify(posts), /pasta-local|sigiloso|private|preinstall|executou|total\(2\)/)
  const before = await state()
  assert.equal(before.rules.find((r) => r.id === original.id).status, 'approved')
  const draft = before.rules.find((r) => r.status === 'draft')
  assert.equal(draft.expected, 1250)
  const again = await inspect()
  again.elements.supersedes.value = original.id
  again.requestSubmit()
  await until(() => !q('dialog').open && q('#toast')?.textContent.includes('já existe'))
  assert.deepEqual((await state()).rules, before.rules)
  q('#rule-detail [data-act="approve"]').click()
  await until(() => q('dialog form[data-action="approve"]'))
  assert.ok(q('dialog [name="impact"]').value)
  assert.equal((await state()).rules.find((r) => r.id === original.id).status, 'approved')
  q('dialog form[data-action="approve"]').requestSubmit()
  await until(() => q('#rule-detail .tag.good'))
  assert.equal((await state()).rules.find((r) => r.id === original.id).replacedBy, draft.id)
})
test('#44 · ambiente incompleto bloqueia a proposta e fechar cancela uma leitura pendente', async (t) => {
  const { root, owner, state } = await site(t)
  const { w, q } = await openPanel(t, root, owner, root + '/#regras')
  const choose = (files) => {
    q('[data-act="discover"]').click()
    const input = q('#test-folder')
    Object.defineProperty(input, 'files', { value: files })
    input.dispatchEvent(new w.Event('change', { bubbles: true }))
  }
  let finish
  choose([
    {
      ...manifest,
      text: () =>
        new Promise((done) => {
          finish = done
        }),
    },
    js,
  ])
  q('dialog [data-act="close"]').click()
  await until(() => !q('dialog').open)
  finish('{}')
  choose([manifest, file('p95.test.js', 'expect(p95Ms).toBeLessThanOrEqual(35)')])
  await until(() => q('[data-candidate]'))
  q('[data-candidate]').click()
  const form = q('dialog form')
  assert.equal(form.checkValidity(), false)
  assert.match(q('#preview').textContent, /ambiente do executor/)
  const expected = JSON.parse(form.elements.expected.value)
  assert.equal(expected.budgetMs, 35)
  expected.environment = { platform: 'linux-x64', runtime: 'node-24', machine: 'ci-1cpu' }
  form.elements.expected.value = JSON.stringify(expected)
  form.elements.expected.dispatchEvent(new w.Event('input', { bubbles: true }))
  assert.equal(form.checkValidity(), true)
  assert.equal((await state()).rules.length, 0)
})

test('#44 · preserva o limite de p95 e a linha mesmo com comentários nas quatro linguagens', async () => {
  const result = await inspectFolder([
    manifest,
    file(
      'latency.test.ts',
      'test("p95", () => {\r\n  expect(p95Ms).toBeLessThanOrEqual(101) // interno\r\n})',
    ),
    file('api/pyproject.toml', '[project]'),
    file('api/test_latency.py', 'def test_time():\n    assert p95_ms <= 102  # interno'),
    file('db/go.mod', 'module example/db'),
    file(
      'db/time_test.go',
      'func TestTime(t *testing.T) {\n  if p95Ms > 103 { t.Error("interno") } // ms\n}',
    ),
    file('ui/Cargo.toml', '[package]'),
    file('ui/tests/time.rs', '#[test]\nfn prazo() {\n  assert!(p95_ms <= 104); /* interno */\n}'),
  ])
  assert.deepEqual(result.notices, [])
  assert.deepEqual(
    result.suggestions.map(({ origin, rule }) => [
      origin.runtime,
      origin.line,
      origin.kind,
      rule.expected.budgetMs,
    ]),
    [
      ['python', 2, 'p95', 102],
      ['go', 2, 'p95', 103],
      ['node', 2, 'p95', 101],
      ['rust', 3, 'p95', 104],
    ],
  )
  assert.doesNotMatch(JSON.stringify(result), /interno/)
})

test('#44 · separa comentários de argumentos literais e não omite uma referência conflitante', async () => {
  const files = [
    manifest,
    file('route.test.js', 'expect(route("https://interno/privado")).toBe(12) // não publicar'),
    file('api/pytest.ini', '[pytest]'),
    file('api/test_color.py', 'assert color("#abcdef") == 4 # cor'),
    file('total.test.js', 'assert.equal(total(2), 15) /* antes */\nassert.equal(total(2), 16) // depois'),
    file('api/test_time.py', 'assert p95_ms <= 120 # antes\nassert p95_ms <= 99'),
  ]
  const result = await inspectFolder(files)
  assert.deepEqual(result, await inspectFolder(files.toReversed()))
  assert.deepEqual(
    result.suggestions.map(({ origin, rule }) => [origin.test, rule.expected]),
    [
      ['api/test_color.py', 4],
      ['route.test.js', 12],
    ],
  )
  assert.equal(result.notices.length, 2)
  assert.ok(result.notices.every((n) => /Conflito/.test(n)))
  assert.doesNotMatch(JSON.stringify(result), /privado|interno|abcdef|antes|depois|publicar/)
})

test('#44 · marca testes explicitamente ignorados para revisão sem usar suas asserções', async () => {
  const files = [
    manifest,
    file('cart.test.js', 'it.skip("pendente", () => {\n  expect(total(2)).toBe(1234)\n})'),
    file('api/pytest.ini', '[pytest]'),
    file(
      'api/test_price.py',
      '@pytest.mark.skip(reason="pendente")\ndef test_price():\n    assert total(2) == 1234',
    ),
    file('db/go.mod', 'module example/db'),
    file(
      'db/price_test.go',
      'func TestPrice(t *testing.T) {\n t.Skip("pendente")\n if total(2) != 1234 { t.Fatal() }\n}',
    ),
    file('ui/Cargo.toml', '[package]'),
    file('ui/tests/price.rs', '#[test]\n#[ignore]\nfn preco() {\n assert_eq!(total(2), 1234);\n}'),
    file('ok.test.js', '// it.skip("pendente")\ntest("it.skip(", () => {\n expect(total(2)).toBe(7)\n})'),
  ]
  const result = await inspectFolder(files)
  assert.deepEqual(
    result.suggestions.map((s) => [s.origin.test, s.rule.expected]),
    [['ok.test.js', 7]],
  )
  assert.equal(result.notices.length, 4)
  assert.ok(result.notices.every((s) => /ignorado/i.test(s)))
  assert.doesNotMatch(JSON.stringify(result), /pendente|1234/)
})

test('#44 · repetir a descoberta sem escolher uma troca recupera a regra ativa no painel e na API', async (t) => {
  const { root, owner, state, action } = await site(t)
  const candidate = await suggestion()
  const current = await action('rule', { ...candidate, name: 'Em vigor', expected: 1250 })
  await action('decide', { ruleId: current.id, status: 'approved' })
  const staged = await action('rule', {
    ...candidate,
    name: 'Em revisão',
    expected: 1500,
    supersedes: current.id,
  })
  const { w, q } = await openPanel(t, root, owner, root + '/#regras')
  q('[data-act="discover"]').click()
  const input = q('#test-folder')
  Object.defineProperty(input, 'files', { value: [manifest, js] })
  input.dispatchEvent(new w.Event('change', { bubbles: true }))
  await until(() => q('[data-act="viewDiscovery"]'))
  assert.equal(q('[data-act="viewDiscovery"]').dataset.id, current.id)
  const existing = await action('rule', candidate)
  assert.equal(existing.id, current.id)
  assert.equal(existing.expected, 1250)
  assert.equal(existing.reused, true)
  const pending = await action('rule', { ...candidate, supersedes: current.id })
  assert.equal(pending.id, staged.id)
  assert.equal(pending.expected, 1500)
  assert.equal((await state()).rules.length, 2)
})

test('#44 · uma versão arquivada não encobre a edição atual do mesmo teste e destino', async (t) => {
  const { action, state } = await site(t)
  const original = await suggestion()
  const rejected = await action('rule', original)
  await action('decide', { ruleId: rejected.id, status: 'archived' })
  assert.equal((await action('rule', original)).id, rejected.id)
  const edited = await action('rule', { ...original, expected: 1400 })
  assert.equal(edited.status, 'draft')
  const repeat = await action('rule', original)
  assert.equal(repeat.id, edited.id)
  assert.equal(repeat.expected, 1400)
  assert.equal(repeat.reused, true)
  assert.equal((await state()).rules.length, 2)
})

test('#44 · uma releitura independente não deve abrir por engano uma substituição pendente', async (t) => {
  const { action, state } = await site(t)
  const candidate = await suggestion()
  const manual = await action('rule', { ...candidate, discovery: undefined, expected: 1000 })
  await action('decide', { ruleId: manual.id, status: 'approved' })
  const pending = await action('rule', { ...candidate, supersedes: manual.id, expected: 1500 })
  await action('rule', candidate, 409)
  const rules = (await state()).rules
  assert.equal(rules.length, 2)
  assert.equal(rules.find((r) => r.id === pending.id).status, 'draft')
  assert.equal(rules.find((r) => r.id === manual.id).status, 'approved')
})
