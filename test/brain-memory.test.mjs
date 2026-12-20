import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../platform/store.mjs'
import { isolatedPostgres, pgOnly } from './postgres.mjs'
import { identity, fixture, call, vector } from './brain-helpers.mjs'

test(
  '#9 · v2 → v3 → v4, erro no DDL, nova tentativa, duas inicializações e extensão indisponível',
  pgOnly,
  async (t) => {
    const { admin, connect, env, schema } = await isolatedPostgres(t)
    await admin.query(`
    CREATE TABLE cp_version (id integer PRIMARY KEY, version integer NOT NULL);
    INSERT INTO cp_version VALUES (1,2);
    CREATE TABLE cp_items (kind text, scope text, id text, stamp bigint, body text, PRIMARY KEY(kind,scope,id));
    INSERT INTO cp_items VALUES ('project','space','a',1,'{"id":"a","w":"space"}');
    CREATE TABLE brain_checkpoints (id text)`)
    await assert.rejects(connect(), /document/)
    assert.deepEqual(
      (
        await admin.query(
          "SELECT version, to_regclass(current_schema() || '.brain_decisions') AS decisions FROM cp_version",
        )
      ).rows,
      [{ version: 2, decisions: null }],
    )
    await admin.query('DROP TABLE brain_checkpoints')
    const unavailable = new URL(env.DATABASE_URL)
    unavailable.searchParams.set('options', '-c search_path=' + schema)
    const withoutVector = () => openStore({ ...env, NODE_ENV: 'production', DATABASE_URL: unavailable.href })
    await assert.rejects(withoutVector(), /CREATE EXTENSION vector/)
    const [a, b] = await Promise.all([connect(), connect()])
    assert.equal((await admin.query('SELECT version FROM cp_version')).rows[0].version, 4)
    const {
      rows: [versions],
    } = await admin.query(
      "SELECT current_setting('server_version') AS pg, extversion FROM pg_extension WHERE extname='vector'",
    )
    t.diagnostic(
      `Node ${process.version} · PostgreSQL ${versions.pg} · pgvector ${versions.extversion} · esquema 4`,
    )
    assert.equal((await a.tx((db) => db.get('project', 'space', 'a'))).w, 'space')
    assert.equal((await call(b, 'search', { text: 'inicial' })).items.length, 0)
    await assert.rejects(withoutVector(), /CREATE EXTENSION vector/)
    const indexes = await admin.query(
      "SELECT indexname FROM pg_indexes WHERE schemaname=$1 AND indexdef LIKE '%USING gin%'",
      [schema],
    )
    assert.deepEqual(indexes.rows.map((i) => i.indexname).sort(), [
      'brain_checkpoints_text',
      'brain_decisions_text',
    ])
  },
)

test('#9 · decisões, auditoria e cp_items compartilham commit e rollback', pgOnly, async (t) => {
  const { store, admin, run, connect } = await fixture(t)
  const op = { key: 'd', text: 'Comprovar integração' }
  await assert.rejects(
    store.tx(async (db) => {
      await db.put('rule', 'a', 'temp', { id: 'temp' })
      const brain = await db.brain(identity)
      await brain.decide(op)
      assert.equal((await brain.search({ text: 'integração' })).items.length, 1)
      assert.equal((await admin.query('SELECT * FROM brain_decisions')).rowCount, 0)
      throw Error('interrupção')
    }),
    /interrupção/,
  )
  assert.equal((await admin.query("SELECT * FROM cp_items WHERE kind IN ('rule','activity')")).rowCount, 0)
  assert.equal((await admin.query('SELECT * FROM brain_operations')).rowCount, 0)
  const expired = await store.tx((db) => db.brain(identity))
  await assert.rejects(expired.decide(op), /Transação encerrada/)
  const a = await run('decide', op)
  const b = await call(await connect(), 'decide', { ...op, key: 'd2', supersedes: a.id })
  assert.equal(b.revision, 2)
  assert.equal(b.supersedes, a.id)
  assert.deepEqual(await run('decide', op), a)
  await assert.rejects(run('decide', { ...op, text: 'Alterada' }), { status: 409 })
  await assert.rejects(run('decide', { ...op, key: 'd3', supersedes: a.id }), { status: 409 })
  await assert.rejects(run('decide', { ...op, supersedes: b.id }, { projectId: 'b' }), { status: 409 })
  await assert.rejects(run('decide', op, { role: 'reader' }), { status: 403 })
  await assert.rejects(run('decide', { ...op, agent: 'bia' }), { status: 400 })
  await assert.rejects(admin.query("UPDATE brain_decisions SET content='novo'"), /imutável/)
  await assert.rejects(admin.query('DELETE FROM brain_decisions WHERE revision=2'), /imutável/)
  assert.equal((await admin.query('SELECT * FROM brain_decisions')).rowCount, 2)
  assert.equal((await admin.query("SELECT * FROM cp_items WHERE kind='activity'")).rowCount, 2)
})

test(
  '#9 · busca textual e distância exata dentro de espaço, projeto, modelo e dimensão',
  pgOnly,
  async (t) => {
    const { run, connect, admin } = await fixture(t)
    const op = { key: 'cache', text: 'Cache compartilhado', embedding: vector([1, 0]) }
    const first = await run('decide', op)
    await run('decide', op, { projectId: 'b' })
    await run('decide', op, { workspaceId: 'other' })
    const far = await run('decide', { ...op, key: 'distante', embedding: vector([3, 0]) })
    await run('decide', { ...op, key: 'modelo', embedding: vector([1, 0], 'outro') })
    await run('decide', { ...op, key: 'dimensão', embedding: vector([1, 0, 1]) })
    const plain = await run('decide', { key: 'simples', text: 'Revisão semântica do cache' })
    const next = await connect()
    const found = await call(next, 'search', { text: 'SEMÂNTICA' }, { role: 'reader' })
    assert.deepEqual(
      found.items.map((i) => i.id),
      [plain.id],
    )
    const nearest = await call(next, 'search', { embedding: op.embedding })
    assert.deepEqual(
      nearest.items.map((i) => [i.id, i.score]),
      [
        [first.id, 0],
        [far.id, 2],
      ],
    )
    const full = await run('search', { text: 'cache' })
    assert.equal(full.items.length, 5)
    const page = await run('search', { text: 'cache', limit: 2, offset: 1 })
    assert.equal(page.truncated, true)
    assert.deepEqual(page.items, full.items.slice(1, 3))
    await assert.rejects(run('search', { text: 'cache' }, { projectId: 'desconhecido' }), { status: 404 })
    for (const embedding of [
      vector([]),
      vector([Infinity]),
      vector([1e50]),
      { ...vector([2, 3]), dimensions: 3 },
    ]) {
      await assert.rejects(run('decide', { ...op, key: 'erro', embedding }), { status: 400 })
      await assert.rejects(run('search', { embedding }), { status: 400 })
    }
    await assert.rejects(
      admin.query(`INSERT INTO brain_decisions
    (workspace_id,project_id,id,author,content,revision,embedding,model,dimensions)
    VALUES ('space','a','x','ana','inválido',1,'[1,2]','local',3)`),
      { code: '23514' },
    )
  },
)
