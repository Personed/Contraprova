import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectFolder, validOrigin } from '../lib/discovery.mjs'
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
  await post('decide', { ruleId: draft.id, status: 'approved' }, 403)
  await action('decide', { ruleId: draft.id, status: 'approved' }, 409)
  await action('decide', { ruleId: draft.id, status: 'archived' })
  assert.equal((await state()).rules.find((r) => r.id === first.id).status, 'approved')
  assert.equal((await action('rule', draftInput)).id, draft.id)
  const second = await action('rule', { ...draftInput, expected: 1500 })
  assert.notEqual(second.id, draft.id)
  const { revision: impact } = await owner.request('rule-impact?p=' + p.id + '&ruleId=' + first.id)
  await action('decide', { ruleId: second.id, status: 'approved', impact })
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
