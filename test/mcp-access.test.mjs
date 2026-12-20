import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hash, token } from '../platform/common.mjs'
import { pgOnly } from './postgres.mjs'
import { client, mcpSite } from './mcp-client.mjs'
import { site } from './helpers.mjs'

test('#10 · SQLite local preserva o acesso clássico e não emite tokens do Brain', async (t) => {
  const { action, root, state } = await site(t)
  assert.equal((await state()).mcpTokens, undefined)
  await action('mcp-token', { action: 'create', agent: 'ana', access: 'read' }, 409)
  const { key } = await action('mcpkey')
  assert.deepEqual(await client(root, key).init(), [
    'analisar_matriz',
    'exemplo_cobranca',
    'consultar_projeto',
  ])
})

test('#10 · somente o titular emite, troca e revoga. Estado e auditoria sem segredo', pgOnly, async (t) => {
  const { create, owner, browser, state, admin, action, p, root } = await mcpSite(t)
  const editor = browser()
  await editor.signup('editor')
  const { code } = await action('invite', { role: 'editor' })
  await editor.request('join', { code })
  editor.workspace = owner.workspace
  const issue = { project: p.id, agent: 'ana', access: 'read', action: 'create' }
  await editor.request('mcp-token', issue, 403)
  await action('mcp-token', { ...issue, access: 'owner' }, 400)
  await action('mcp-token', { ...issue, days: 0 }, 400)
  const a = await create('ana', 'read')
  await action('mcp-token', issue, 409)
  assert.equal((await editor.request('state?p=' + p.id)).mcpTokens, undefined)
  const first = client(root, a.key)
  await first.init()
  const publicState = await state()
  assert.equal(publicState.mcpTokens[0].agent, 'ana')
  for (const value of [a.key, hash(a.key)]) assert.ok(!JSON.stringify(publicState).includes(value))
  const stored = (await admin.query('SELECT * FROM cp_items')).rows
  assert.ok(!JSON.stringify(stored).includes(a.key))
  assert.ok(stored.some((i) => i.kind === 'mcpBearer' && i.id === hash(a.key)))
  const rotate = { action: 'rotate', agent: 'ana', id: a.id }
  await action('mcp-token', { ...rotate, access: 'coordinate' }, 400)
  await editor.request('mcp-token', { ...rotate, project: p.id }, 403)
  const replacement = await action('mcp-token', rotate)
  assert.equal(replacement.access, 'read')
  assert.notEqual(replacement.key, a.key)
  await action('mcp-token', rotate, 409)
  await first.rpc('tools/list', {}, 401)
  const second = client(root, replacement.key)
  await second.init()
  await action('mcp-token', { action: 'revoke', agent: 'ana', id: replacement.id })
  await second.rpc('tools/list', {}, 401)
  assert.deepEqual((await state()).mcpTokens, [])
  assert.equal((await admin.query("SELECT * FROM cp_items WHERE kind='mcpBearer'")).rowCount, 0)
  assert.equal(
    (await admin.query("SELECT * FROM cp_items WHERE kind='mcpAudit' AND body::jsonb->>'outcome'='ok'"))
      .rowCount,
    4,
  )
})

test(
  '#10 · credenciais ausentes, de executor, expiradas e tentativas de mudar a identidade',
  pgOnly,
  async (t) => {
    const { root, create, admin, action } = await mcpSite(t)
    for (const key of [undefined, (await action('key')).key, 'cpm_' + 'A'.repeat(43)]) {
      await client(root, key).rpc('tools/list', {}, 401)
    }
    const a = await create('ana')
    const m = client(root, a.key)
    const list = { jsonrpc: '2.0', method: 'tools/list', id: 1 }
    assert.equal((await m.post(list, {}, '/mcp?project=outro')).status, 400)
    assert.equal((await m.post(list, {}, '/mcp/outro')).status, 404)
    assert.equal((await m.post(list, { 'x-workspace': 'outro' })).status, 400)
    assert.equal((await m.post(list, { origin: 'https://invalido.example' })).status, 403)
    assert.equal((await m.rpc('tools/list', { projectId: 'outro' })).error.code, -32602)
    assert.equal((await m.call('aprovar_regra')).error.code, -32602)
    const events = (await admin.query("SELECT body FROM cp_items WHERE kind='mcpAudit'")).rows
    assert.ok(events.every((e) => JSON.parse(e.body).outcome === 'denied'))
    await admin.query(`UPDATE cp_items SET body=jsonb_set(body::jsonb,'{expiresAt}','"2000-01-01T00:00:00Z"')::text
    WHERE kind='mcpAgent' AND id='ana'`)
    await m.rpc('initialize', {}, 401)
    await m.rpc('tools/call', { name: 'get_project_context' }, 401)
    assert.equal((await m.post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 401)
  },
)

test(
  '#10 · um ID de projeto ambíguo em dois espaços bloqueia o acesso em vez de compartilhar dados',
  pgOnly,
  async (t) => {
    const { api, root, p, create, action } = await mcpSite(t)
    const classic = client(root, (await action('mcpkey')).key)
    const agent = client(root, (await create('davi')).key)
    await api.store.tx((db) => db.put('project', 'outro', p.id, { id: p.id, w: 'outro', name: p.name }))
    for (const user of [classic, agent]) {
      await user.rpc('tools/list', {}, 401)
      await user.rpc('tools/call', { name: 'get_project_context' }, 401)
    }
  },
)

test(
  '#10 · atualização do esquema 3 preserva o histórico e os limites de uma chave clássica',
  pgOnly,
  async (t) => {
    const key = 'cpr_' + token(),
      digest = hash(key)
    const { admin, root } = await mcpSite(t, async (db) => {
      await db.query(`CREATE TABLE cp_version (id integer PRIMARY KEY, version integer NOT NULL);
      INSERT INTO cp_version VALUES (1,3);
      CREATE TABLE cp_items (kind text NOT NULL, scope text NOT NULL, id text NOT NULL, stamp bigint NOT NULL, body text NOT NULL, PRIMARY KEY(kind,scope,id))`)
      await db.query(readFileSync(new URL('../platform/brain/003.sql', import.meta.url), 'utf8'))
      await db.query(
        `INSERT INTO cp_items VALUES ('project','espaco','original',1,$1),
       ('reader','',$2,2,'{"w":"espaco","p":"original"}')`,
        [JSON.stringify({ w: 'espaco', id: 'original', name: 'Anterior', readerHash: digest }), digest],
      )
      await db.query(`INSERT INTO brain_decisions(workspace_id,project_id,id,author,content,revision)
      VALUES('espaco','original','d','agente','Memória reservada',1)`)
    })
    const old = client(root, key)
    assert.equal((await admin.query('SELECT version FROM cp_version')).rows[0].version, 4)
    assert.equal(
      (await admin.query('SELECT content FROM brain_decisions')).rows[0].content,
      'Memória reservada',
    )
    assert.deepEqual(await old.init(), ['analisar_matriz', 'exemplo_cobranca', 'consultar_projeto'])
    assert.deepEqual(await old.tool('consultar_projeto'), { project: 'Anterior', rules: [], regressions: [] })
    for (const name of ['get_project_context', 'claim_task', 'register_decision'])
      assert.equal((await old.call(name)).error.code, -32602)
    assert.equal(
      (await admin.query("SELECT * FROM cp_items WHERE kind IN ('mcpBearer','mcpAgent')")).rowCount,
      0,
    )
  },
)
