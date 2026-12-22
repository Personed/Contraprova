import assert from 'node:assert/strict'
import { fixture } from './checks-fixture.mjs'
import { isolatedPostgres } from './postgres.mjs'
import { lease } from './brain-helpers.mjs'
import { client } from './mcp-client.mjs'

const propose = 'propose_fix_v1'
const repo = 'org/fixture'
const file = 'src/total.js'
const head = '1'.repeat(40)
const tree = 'b'.repeat(40)
const blob = 'c'.repeat(40)
const nextTree = 'd'.repeat(40)
const commit = 'e'.repeat(40)
const before = 'return previous + total'
const after = 'return total /* <img src=x> */'
const source = 'function count(previous, total) { ' + before + ' }\n'
const policy = {
  action: 'enable',
  repo,
  agent: 'bia',
  paths: [file],
  approval: 'owner',
  maxAttempts: 2,
  maxCostCents: 40,
  ttlSeconds: 600,
}

async function scenario(t) {
  const pg = await isolatedPostgres(t)
  const f = await fixture(t, await pg.connect())
  const account = async (agent, access) => {
    const token = await f.action('mcp-token', { action: 'create', agent, access })
    return { ...client(f.root, token.key), token }
  }
  const a = await account('ana', 'coordinate')
  const b = await account('bia', 'handoff')
  const enable = (overrides, status) => f.action('repair-policy', { ...policy, ...overrides }, status)
  const stop = () => f.action('repair-policy', { action: 'stop' })
  const editor = f.browser()
  await editor.signup('editor')
  const { code } = await f.action('invite', { role: 'editor' })
  await editor.request('join', { code })
  editor.workspace = f.owner.workspace
  return { ...pg, ...f, a, b, account, enable, stop, editor }
}

async function transfer(f, reproduce = true) {
  f.prs[0].head.ref = 'feat/count'
  f.prs[0].base.repo = { id: 3 }
  f.prs[1].head.ref = 'feat/neighbor'
  f.prs[1].base.repo = { id: 3 }
  const job = await f.start()
  await f.complete(job, 200, { 1: 2500, 3: 2500 })
  await f.drain()
  const {
    cases: [issue],
    runs,
  } = await f.a.tool('get_project_context')
  const run = runs.find((row) => row.id === issue.lastRun)
  const proof = {
    ruleId: run.ruleId,
    ruleRevision: run.ruleRevision,
    caseId: issue.id,
    caseRevision: issue.caseRevision,
    runId: run.id,
    runRevision: run.runRevision,
  }
  const d = await f.a.tool('register_decision', { key: 'd', text: 'Contagem duplicada', proof })
  await f.a.tool('create_task', { key: 't', decisionId: d.id, title: 'Investigar' })
  const task = await f.a.tool('claim_task', { key: 'lock', ttlSeconds: 300 })
  const { uri } = await f.a.tool('transfer_case_v1', {
    key: 'pass',
    ...lease(task),
    to: 'bia',
    maxMeasurements: 8,
    ttlSeconds: 240,
  })
  if (reproduce) {
    await f.b.tool('reproduce_case_v1', { uri })
    const check = await f.runner('claim', { protocol: 1, handoff: 1 })
    await f.complete(check, 200, { 1: 2500 })
    const { result } = await f.b.rpc('resources/read', { uri })
    assert.equal(JSON.parse(result.contents[0].text).status, 'reproduced')
  }
  const args = { uri, head, path: file, before, after, costCents: 25 }
  const send = (changes, status) => f.b.tool(propose, { ...args, ...changes }, status)
  const review = ({ id, digest }, action = 'approve', status) =>
    f.action('repair-review', { id, digest, action }, status)
  return { send, review, args }
}

// Só esta instalação simulada aceita escrita. Nenhum token ou repositório externo.
function simulate(f) {
  const writes = [],
    tokens = []
  const g = { writes, tokens, mode: '100644', source }
  f.remote.installation = {
    permissions: { contents: 'write', pull_requests: 'write', checks: 'write', metadata: 'read' },
  }
  f.remote.respond = async (path, { method, body }) => {
    const data = body && JSON.parse(body)
    const ok = Response.json.bind(Response)
    if (path.endsWith('/access_tokens')) {
      tokens.push(data)
      return
    }
    if (method !== 'GET') writes.push({ path, method, data })
    if (path.endsWith('/git/commits/' + head)) return ok({ sha: head, tree: { sha: tree } })
    if (path.endsWith('/git/trees/' + tree))
      return ok({
        truncated: false,
        tree: [{ path: file, type: 'blob', mode: g.mode, sha: blob, size: Buffer.byteLength(g.source) }],
      })
    if (path.endsWith('/git/blobs/' + blob))
      return ok({ sha: blob, encoding: 'base64', content: Buffer.from(g.source).toString('base64') })
    if (path.endsWith('/git/trees')) return ok({ sha: nextTree })
    if (path.endsWith('/git/commits')) return ok({ sha: commit })
    if (path.endsWith('/git/refs')) {
      g.branch = data.ref.slice('refs/heads/'.length)
      g.tip = data.sha
      await g.onBranch?.()
      return ok({ ref: data.ref, object: { type: 'commit', sha: g.tip } })
    }
    if (g.branch && path.endsWith('/git/ref/heads/' + g.branch))
      return ok({ ref: 'refs/heads/' + g.branch, object: { type: 'commit', sha: g.tip } })
    if (g.branch && path.endsWith('/branches/' + g.branch))
      return ok({ name: g.branch, protected: !!g.protected, commit: { sha: g.tip } })
    if (path.endsWith('/pulls') && method === 'GET' && g.draft) return ok([g.draft])
    if (path.endsWith('/pulls') && method === 'POST') {
      g.draft = {
        number: 71,
        draft: data.draft,
        state: 'open',
        head: { ref: data.head, sha: commit, repo: { id: 3 } },
        base: { ref: data.base, sha: head, repo: { id: 3 } },
      }
      if (g.lost) throw Error('Resposta perdida')
      return ok(g.draft)
    }
    if (path.endsWith('/pulls/71')) {
      if (method === 'PATCH') Object.assign(g.draft, data)
      return ok(g.draft)
    }
    if (g.branch && path.endsWith('/git/refs/heads/' + g.branch) && method === 'DELETE') {
      g.removed = true
      return new Response(null, { status: 204 })
    }
  }
  return g
}

export {
  propose,
  repo,
  file,
  head,
  tree,
  nextTree,
  commit,
  before,
  after,
  source,
  policy,
  scenario,
  transfer,
  simulate,
}
