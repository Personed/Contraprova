import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../platform/store.mjs'
import { validateConfig } from '../platform/config.mjs'
import { site, rule, sample } from './helpers.mjs'

test('Produção exige HTTPS, código inicial e PostgreSQL com certificado de cliente na Vertra Cloud', () => {
  const cfg = {
    NODE_ENV: 'production',
    SETUP_CODE: 'x'.repeat(32),
    APP_URL: 'https://teste.vertraweb.app',
    DATABASE_URL: 'postgres://user:some-secret@maintest.db.usa1.vertraweb.app:11530/app',
  }
  const bad = validateConfig(cfg)
  assert.match(bad.join(' '), /PG_CLIENT_CERT/)
  assert.doesNotMatch(bad.join(' '), /some-secret/)
  assert.deepEqual(validateConfig({ ...cfg, DATABASE_URL: 'postgres://localhost:5432/testrun' }), [])
  assert.ok(validateConfig({ NODE_ENV: 'production', APP_URL: 'http://example.com/' }).length >= 3)
  assert.deepEqual(validateConfig({ SETUP_CODE: 's'.repeat(32), APP_URL: 'http://localhost:8080' }), [])
})
test('MCP protege rascunhos, separa projetos e revoga o acesso de leitura', async (t) => {
  const { action, root, state, owner, p } = await site(t)
  const r = await action('rule', rule)
  await action('decide', { ruleId: r.id, status: 'approved' })
  await action('rule', { ...rule, name: 'Oculta' })
  await action('import', { report: sample(), ruleId: r.id })
  const other = await owner.request('project', { name: 'Outro' })
  const read = async (key) =>
    fetch(root + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'consultar_projeto' },
      }),
    })
  const { key } = await action('mcpkey')
  const data = (await (await read(key)).json()).result.structuredContent
  assert.equal(data.project, p.name)
  assert.equal(data.rules.length, 1)
  assert.equal(data.regressions.length, 1)
  assert.equal(data.rules[0].id, r.id)
  const publicState = JSON.stringify(await state())
  assert.ok(!publicState.includes(key) && !publicState.includes('readerHash'))
  const second = await owner.request('mcpkey', { project: other.id })
  assert.equal((await (await read(second.key)).json()).result.structuredContent.rules.length, 0)
  const rotated = await action('mcpkey')
  assert.equal((await read(key)).status, 401)
  await action('mcpkey', { revoke: true })
  assert.equal((await read(rotated.key)).status, 401)
  await owner.request('runner/claim', {}, 401, { authorization: 'Bearer ' + key })
})
test('Outros titulares não gastam a chave de IA da instalação por padrão', async (t) => {
  const { browser, state } = await site(t, {
    env: { OPENAI_API_KEY: 'chave-do-servidor' },
    fetcher: () => assert.fail('A geração não deve sair do servidor'),
  })
  const outside = browser()
  await outside.signup('fora')
  const { id } = await outside.request('project', { name: 'Sem acesso' })
  assert.ok((await state()).config.openai)
  assert.ok(!(await outside.request('state')).config.openai)
  await outside.request('generate', { project: id, prompt: 'cenário' }, 409)
})

test('#9 · ALLOW_SQLITE não substitui o PostgreSQL em produção', async () => {
  const config = {
    NODE_ENV: 'production',
    SETUP_CODE: 'x'.repeat(32),
    APP_URL: 'https://example.com',
    ALLOW_SQLITE: '1',
    DB_FILE: ':memory:',
  }
  assert.deepEqual(validateConfig(config), ['Defina DATABASE_URL para produção.'])
  await assert.rejects(openStore(config), /DATABASE_URL/)
  const local = await openStore({ DB_FILE: ':memory:' })
  assert.equal(local.driver, 'sqlite')
  assert.equal(await local.tx((db) => db.brain), undefined)
  await local.close()
})
