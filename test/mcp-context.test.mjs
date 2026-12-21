import test from 'node:test'
import assert from 'node:assert/strict'
import { pgOnly } from './postgres.mjs'
import { rule, sample } from './helpers.mjs'
import { client, mcpSite } from './mcp-client.mjs'
import { call, lease, vector } from './brain-helpers.mjs'

const context = 'get_project_context'
test(
  '#12 · uma URL filtra ferramentas, mantém a leitura clássica e impede troca de projeto',
  pgOnly,
  async (t) => {
    const { root, create, action, listen, p } = await mcpSite(t)
    const global = 'g'.repeat(40)
    const endpoint = await listen(global)
    const classic = client(endpoint, (await action('mcpkey')).key)
    const calc = client(endpoint, global)
    const shared = ['analisar_matriz', 'exemplo_cobranca']
    assert.deepEqual(await classic.init(), [...shared, 'consultar_projeto'])
    assert.deepEqual(await calc.init(), shared)
    assert.equal((await classic.tool('consultar_projeto')).project, p.name)
    assert.ok((await calc.tool('exemplo_cobranca')).status)
    assert.equal((await calc.tool('analisar_matriz', { expected: 2, values: [2, 2] })).status, 'passed')
    for (const m of [classic, calc]) {
      for (const name of [context, 'claim_task', 'register_decision'])
        assert.equal((await m.call(name)).error.code, -32602)
    }
    const m = client(root, (await create('leitora', 'read')).key)
    assert.deepEqual(await m.init(), [context])
    for (const name of ['create_task', 'claim_task', 'save_checkpoint', 'register_decision', 'link_proof'])
      assert.equal((await m.call(name)).error.code, -32602)
    for (const args of [
      { projectId: p.id },
      { project: p.name },
      { path: '../a' },
      { workspaceId: 'x' },
      { agent: 'a' },
      { offset: -1 },
      { limit: 26 },
      { offset: 10001 },
      { text: 'x', embedding: vector([1]) },
    ])
      await m.tool(context, args, 400)
    await m.tool(context, { taskId: 'outra' }, 404)
  },
)

test(
  '#12 · mesmo espaço, nome, agente e IDs locais. Isolamento antes da classificação e nas duas páginas',
  pgOnly,
  async (t) => {
    const { root, create, action, owner, p, api, admin } = await mcpSite(t)
    const other = await owner.request('project', { name: p.name })
    const { id: ruleId } = await action('rule', rule)
    await action('decide', { ruleId, status: 'approved' })
    await action('rule', { ...rule, name: 'Rascunho interno' })
    const token = await create('mesmo', 'read')
    const a = client(root, token.key)
    const b = client(root, (await create('mesmo', 'read', other.id)).key)
    const who = { workspaceId: owner.workspace, projectId: p.id, agent: 'autor' }
    const write = (op, args) => call(api.store, op, args, who)
    const d = await write('decide', { key: 'd', text: 'Consumo local A', embedding: vector([2, 0]) })
    const task = await write('createTask', { key: 't', title: 'Medir A', decisionId: d.id })
    const claim = await write('claim', { key: 'a' })
    const c = await write('checkpoint', {
      ...lease(claim),
      key: 's',
      progress: 40,
      summary: 'Consumo parcial A',
      decisionId: d.id,
      embedding: vector([3, 0]),
    })
    await write('decide', { key: 'extra', text: 'Sem representação numérica' })
    await write('decide', { key: 'modelo', text: 'Outro modelo', embedding: vector([0, 0], 'outro') })
    await write('decide', { key: 'dimensao', text: 'Outra dimensão', embedding: vector([0]) })
    await api.store.tx((db) =>
      db.put('rule', other.id, ruleId, { ...rule, id: ruleId, status: 'approved', name: 'Privado B' }),
    )
    const shared = [owner.workspace, p.id, other.id]
    await admin.query(
      `INSERT INTO brain_decisions (workspace_id,project_id,id,author,content,revision,embedding,model,dimensions)
    SELECT $1,$3,id,author,'Consumo consumo consumo privado B',revision,'[0,0]'::vector,'local',2
    FROM brain_decisions WHERE workspace_id=$1 AND project_id=$2`,
      shared,
    )
    await admin.query(
      `INSERT INTO brain_tasks (workspace_id,project_id,id,decision_id,title,priority)
    SELECT $1,$3,id,decision_id,'Medir B',priority FROM brain_tasks WHERE workspace_id=$1 AND project_id=$2`,
      shared,
    )
    for (const query of [{ text: 'consumo' }, { embedding: vector([0, 0]) }]) {
      const pages = await Promise.all(
        [0, 1].map((offset) => a.tool(context, { ...query, limit: 1, offset, taskId: task.taskId })),
      )
      assert.deepEqual(
        pages.map((v) => v.page.truncated.matches),
        [true, false],
      )
      assert.deepEqual(pages.map((v) => v.matches[0].id).sort(), [d.id, c.id].sort())
      assert.equal(pages[0].rules[0].name, rule.name)
      assert.equal(pages[1].rules.length, 0)
      assert.equal(pages[0].locks[0].holder, 'autor')
      assert.equal(pages[1].selectedTask.checkpoint.id, c.id)
      assert.ok(
        !/privado B|medir B|rascunho interno|mcpBearer|readerHash|workerHash|aiSecret/i.test(
          JSON.stringify(pages),
        ),
      )
      const second = await b.tool(context, { ...query, limit: 1, offset: 1, taskId: task.taskId })
      assert.equal(second.page.truncated.matches, true)
      assert.match(second.matches[0].text, /privado B/)
      assert.equal(second.selectedTask.title, 'Medir B')
      assert.equal(second.selectedTask.checkpoint, null)
      assert.deepEqual(second.locks, [])
    }
    const data = await b.tool(context)
    assert.equal(data.rules[0].name, 'Privado B')
    assert.equal(data.rules[0].id, ruleId)
    assert.deepEqual(data.checkpoints, [])
    assert.equal((await a.tool(context, { text: 'numérica' })).matches.length, 1)
    const replacement = await action('mcp-token', { action: 'rotate', id: token.id, agent: token.agent })
    await a.rpc('tools/call', { name: context }, 401)
    assert.equal((await client(root, replacement.key).tool(context)).project.id, p.id)
  },
)

test(
  '#12 · o veredito vem da execução oficial. Sem banco, nenhum dado parcial ou aprovação implícita',
  pgOnly,
  async (t) => {
    const { root, admin, p, create, action, owner, api, listen } = await mcpSite(t)
    const { id: ruleId } = await action('rule', rule)
    await action('decide', { ruleId, status: 'approved' })
    await action('import', { ruleId, report: sample() })
    const { key } = await create('ana', 'read')
    const a = client(root, key)
    const other = await owner.request('project', { name: p.name })
    const b = client(root, (await create('bia', 'read', other.id)).key)
    const initial = await a.tool(context)
    const [run] = initial.runs
    const [issue] = initial.cases
    assert.deepEqual(initial.proofs, [])
    assert.equal(run.ruleRevision, initial.rules[0].ruleRevision)
    const proof = {
      ruleId,
      ruleRevision: run.ruleRevision,
      runId: run.id,
      runRevision: run.runRevision,
      caseId: issue.id,
      caseRevision: issue.caseRevision,
    }
    const d = await call(
      api.store,
      'decide',
      { key: 'd', text: 'Verificar', proof },
      { workspaceId: owner.workspace, projectId: p.id },
    )
    const current = await a.tool(context)
    assert.equal(current.proofs[0].id, d.proofId)
    const route = '/#execucoes/' + p.id + '/' + run.id
    assert.equal(current.proofs[0].reviewPath, route)
    assert.equal(current.runs[0].reviewPath, route)
    assert.equal(current.cases[0].reviewPath, route)
    const delivery = await owner.request('run?p=' + p.id + '&id=' + run.id)
    assert.equal(delivery.decisions[0].text, 'Verificar')
    assert.equal(delivery.finding.id, issue.id)
    await owner.request('run?p=' + other.id + '&id=' + run.id, null, 404)
    assert.equal(current.proofs[0].status, run.status)
    assert.equal(current.proofs[0].revision, 1)
    for (const [k, v] of Object.entries(proof)) assert.equal(current.proofs[0][k], v)
    assert.equal(current.runs[0].report, undefined)
    const empty = await b.tool(context)
    for (const field of Object.keys(empty.page.truncated)) {
      assert.deepEqual(empty[field], [])
      assert.equal(empty.page.truncated[field], false)
    }
    await admin.query(
      `UPDATE cp_items SET body=jsonb_set(body::jsonb,'{summary,status}','"inconclusive"')::text WHERE kind='run' AND scope=$1`,
      [p.id],
    )
    assert.equal((await a.tool(context)).proofs[0].status, 'inconclusive')
    await admin.query("DELETE FROM cp_items WHERE kind='run' AND scope=$1", [p.id])
    await a.tool(context, {}, 409)
    const offline = client(await listen('', { offline: true }), key)
    await offline.rpc('tools/list', {}, 503)
    await offline.rpc('tools/call', { name: context }, 503)
    await admin.query('ALTER TABLE brain_tasks RENAME COLUMN priority TO offline')
    try {
      const res = await a.post({ id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name: context } })
      assert.equal(res.status, 503)
      assert.equal(res.headers.get('retry-after'), '2')
      assert.deepEqual(await res.json(), { error: 'MCP temporariamente indisponível.' })
    } finally {
      await admin.query('ALTER TABLE brain_tasks RENAME COLUMN offline TO priority')
    }
  },
)
