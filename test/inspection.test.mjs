import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { site, sample } from './helpers.mjs'
import { fixture } from './checks-fixture.mjs'
import { mcpSite } from './mcp-client.mjs'
import { pgOnly } from './postgres.mjs'
import { openPanel, until } from './panel-helpers.mjs'

const execute = promisify(execFile)
const demo = JSON.parse(readFileSync(new URL('../web/demo.json', import.meta.url)))
const format = 'counter/inspection/1'
const key = 'cpm_' + 'Q'.repeat(43)
const id = 'a'.repeat(24)
const secret = 'SENTINELA_PRIVADA'
const tokenEnv = (root, token = key) => ({ CP_URL: root, CP_INSPECT_TOKEN: token })
const inspect = (ref) => 'inspect?ref=' + encodeURIComponent(ref)
const route = (f, ref) => inspect(ref) + '&p=' + f.p.id
const path = (f, run) => '/#execucoes/' + f.p.id + '/' + run.id

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'counter-inspect-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function save(t, data) {
  const file = join(temporary(t), 'evidencia.json')
  writeFileSync(file, JSON.stringify(data))
  return file
}
async function cli(args, status, env = {}) {
  const r = await execute(process.execPath, ['cli.mjs', 'inspect', ...args], {
    env: { PATH: process.env.PATH, ...env },
    timeout: 15000,
  }).catch((e) => e)
  assert.equal(r.code ?? 0, status, r.stderr)
  for (const forbidden of [key, secret, env.CP_INSPECT_TOKEN].filter(Boolean))
    assert.ok(!(r.stdout + r.stderr).includes(forbidden))
  if (!args.includes('--json')) return r.stdout
  assert.equal(r.stderr, '')
  const value = JSON.parse(r.stdout)
  assert.equal(value.format, args.includes('--against') && !value.error ? 'counter/comparison/1' : format)
  return value
}
async function serve(t, handle) {
  const server = createServer(handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return 'http://127.0.0.1:' + server.address().port
}

function verifyComparison(result) {
  assert.equal(result.format, format)
  assert.deepEqual(result.matrix.minimal, ['A+B+C'])
  assert.equal(result.matrix.finalPassed, true)
  assert.equal(result.matrix.rows.find((r) => r.mask === 7).value, 2500)
  assert.equal(result.sequences.find((s) => s.order === 'ABCDE').steps[4].maskedBy, 'D')
  const plan = result.plans.find((p) => p.order === 'ABDCE' && p.rollback === 'DC')
  assert.equal(plan.status, 'failed')
  assert.equal(plan.steps[0].reopened, true)
  assert.equal(plan.steps[0].value, 2500)
  assert.equal(plan.steps[0].evidence, '#/sequences/0/rollbacks/1/steps/0')
  assert.equal(plan.recommendation.rollback, 'CD')
  assert.deepEqual(result.commits, demo[2].commits)
}

test('#52 · CLI offline distingue ordem, reversão, lacuna e correção sem buscar a rede', async (t) => {
  let requests = 0
  const root = await serve(t, (_, res) => {
    requests++
    res.end()
  })
  const report = structuredClone(demo[2])
  report.rule = secret
  report.branches[1] = secret
  report.unit = secret
  report.extra = key
  const input = save(t, report)
  const args = ['--offline', input, '--json']
  const result = await cli(args, 1, tokenEnv(root))
  assert.equal(result.freshness, 'offline')
  assert.equal(result.reviewPath, null)
  assert.equal(result.revision, null)
  verifyComparison(result)
  assert.deepEqual(await cli(args, 1), result)
  const text = await cli(['--offline', input], 1)
  assert.match(text, /offline/i)
  assert.match(text, /ABDCE.*DC.*CD/)
  const correct = await cli(['--offline', save(t, demo[3]), '--json'], 0)
  assert.ok(correct.plans.every((p) => p.status === 'passed'))
  const gap = sample(false)
  gap.rows[1] = { mask: 1, value: null, error: 'not_selected' }
  const missing = await cli(['--offline', save(t, gap), '--json'], 2)
  assert.equal(missing.matrix.status, 'incomplete')
  assert.equal(missing.matrix.rows[1].reason, 'not_selected')
  assert.equal(requests, 0)
})

test('#52 · dados estruturados e metadados não viram texto, argumento ou destino de revisão', async (t) => {
  const report = {
    ...sample(),
    format: 'counter/2',
    contract: { version: 2, type: 'json' },
    ruleRevision: 'b'.repeat(64),
    expected: { access: secret },
    reviewPath: 'https://example.invalid/' + key,
    rows: sample().rows.map(({ mask }) => ({ mask, value: { access: mask === 7 ? key : secret } })),
  }
  const result = await cli(['--offline', save(t, report), '--json'], 1)
  assert.equal(result.matrix.rows[7].status, 'failed')
  assert.equal(result.matrix.rows[7].value, null)
  assert.equal(result.reviewPath, null)
  for (const invalid of [
    { ...sample(), commits: [secret] },
    { ...sample(), repeat: '1 && ' + secret },
    { ...sample(), rows: [] },
    { ...sample(), extra: 'x'.repeat(1100000) },
  ]) {
    const error = await cli(['--offline', save(t, invalid), '--json'], 2)
    assert.equal(error.error.code, 'invalid_report')
  }
})

test('#52 · CLI recusa segredos nos argumentos, origem insegura e redirecionamento sem expor respostas', async (t) => {
  const requests = []
  const root = await serve(t, (req, res) => {
    requests.push([req.url, req.headers.authorization])
    res.writeHead(302, { location: '/destino/' + secret })
    res.end(secret)
  })
  const env = tokenEnv(root)
  for (const [args, bad] of [
    [[id, '--token', key], env],
    [[key], env],
    [[id, '--offline', secret], env],
    [[id, '--against', id, '--against', id], env],
    [['--offline', secret, '--offline', secret, '--against', secret], env],
    [[id], tokenEnv('http://remote.invalid')],
    [[id], tokenEnv('https://user:' + secret + '@example.test')],
    [[id], tokenEnv(root + '?secret=' + secret)],
    [['https://other.invalid/#execucoes/' + id + '/' + id], env],
    [[id], tokenEnv(root, 'cp_' + 'A'.repeat(43))],
  ])
    assert.ok((await cli([...args, '--json'], 2, bad)).error.code)
  assert.equal(requests.length, 0)
  assert.ok((await cli([id, '--json'], 2, env)).error.code)
  assert.deepEqual(requests, [['/api/inspect?ref=' + id, 'Bearer ' + key]])
})

test('#52 · leitor vê a mesma comparação do painel por execução, caso e SHA sem receber os dados brutos', async (t) => {
  const f = await site(t)
  const reader = f.browser()
  await reader.signup('leitora', (await f.action('invite', { role: 'viewer' })).code)
  const run = await f.action('import', { report: { ...demo[2], rule: secret }, agents: [secret] })
  const read = (ref, status) => reader.request(route(f, ref), null, status)
  const result = await read(run.id)
  verifyComparison(result)
  assert.equal(result.freshness, 'recorded')
  assert.equal(result.reviewPath, path(f, run))
  assert.equal(result.revision.run, run.id)
  assert.equal(result.revision.project, f.p.id)
  assert.ok(!JSON.stringify(result).includes(secret))
  const panel = await reader.request('run?p=' + f.p.id + '&id=' + run.id)
  assert.deepEqual(panel.inspection, result)
  assert.deepEqual(await read('case:' + panel.finding.id), result)
  assert.deepEqual(await read('sha:' + demo[2].commits[1]), result)
  const { q } = await openPanel(t, f.root, reader, f.root + result.reviewPath)
  await until(() => q('.inspection'))
  assert.match(q('.inspection').textContent, new RegExp('inspect ' + run.id))
  assert.match(q('.rollback-results').textContent, /Falha ao retirar D/)
  await reader.request('import', { project: f.p.id, report: demo[3] }, 403)
  assert.equal((await f.state()).usage, 1)
  const other = await f.owner.request('project', { name: 'Separado' })
  await reader.request(inspect(run.id) + '&p=' + other.id, null, 404)
  await read('sha:' + demo[2].commits[1].slice(0, 7), 400)
  await f.action('import', { report: demo[2] })
  await read('sha:' + demo[2].commits[1], 409)
  const member = (await f.state()).members.find((m) => m.name === 'leitora')
  await f.action('remove', { uid: member.uid })
  await read(run.id, 403)
})

test('#52 · a referência de PR segue o Check e o ID anterior permanece visivelmente desatualizado', async (t) => {
  const f = await fixture(t)
  const job = await f.start()
  await f.complete(job, 200, { 3: 2500 })
  await f.drain()
  const read = (ref, status) => f.owner.request(route(f, ref), null, status)
  const current = await read('pr:1')
  const review = new URL(f.checks.at(-1).details_url)
  assert.equal(current.reviewPath, '/' + review.hash)
  assert.equal(current.freshness, 'current')
  assert.equal(current.revision.pr, 1)
  assert.equal(current.revision.check, f.checks[0].id)
  assert.equal(current.commits[1], job.heads[0].sha)
  assert.deepEqual(await read(current.revision.run), current)
  f.prs[0].head.sha = '6'.repeat(40)
  await f.pull(0, 'synchronize')
  await read('pr:1', 409)
  const old = await read(current.revision.run)
  assert.equal(old.freshness, 'stale')
  const { q } = await openPanel(t, f.root, f.owner, f.root + current.reviewPath)
  await until(() => q('.inspection'))
  assert.match(q('.inspection').textContent, /desatualizad/i)
  await f.drain()
  await f.complete(await f.claim())
  await f.drain()
  const fresh = await read('pr:1')
  assert.notEqual(fresh.revision.run, current.revision.run)
  assert.equal(fresh.commits[1], f.prs[0].head.sha)
  assert.equal(fresh.matrix.status, 'passed')
  assert.equal((await f.state()).usage, 2)
})

async function editor(t, env, reference, file, packaged = false) {
  const output = temporary(t)
  const dir = join(output, packaged ? 'extension' : 'counter-vscode')
  if (packaged) {
    const { stdout } = await execute(process.execPath, ['scripts/vsix.mjs', output])
    const archive = stdout.trim()
    if (process.platform === 'win32') await execute('tar', ['-xf', archive, '-C', output])
    else await execute('unzip', ['-q', archive, '-d', output])
    assert.match(
      readFileSync(join(output, 'extension.vsixmanifest'), 'utf8'),
      /Microsoft.VisualStudio.Code.Manifest/,
    )
    assert.match(readFileSync(join(output, '[Content_Types].xml'), 'utf8'), /vsixmanifest/)
    await assert.rejects(execute(process.execPath, ['scripts/vsix.mjs', output]))
  } else await execute(process.execPath, ['scripts/editor.mjs', dir])
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json')))
  const { register } = await import(pathToFileURL(join(dir, manifest.main)))
  const commands = new Map()
  const history = { errors: [], diff: [], links: [], copied: [], messages: [] }
  let provider
  const window = {
    showInputBox: async () => reference,
    showOpenDialog: async () => [{ scheme: 'file', fsPath: file }],
    showInformationMessage: async (message, action) => {
      history.messages.push(message)
      return action
    },
    showErrorMessage: (message) => history.errors.push(message),
  }
  const host = {
    window,
    Uri: { parse: (s) => new URL(s) },
    commands: {
      registerCommand: (command, fn) => commands.set(command, fn),
      executeCommand: (name, left, right, title) => {
        assert.equal(name, 'vscode.diff')
        window.activeTextEditor = { document: { uri: right } }
        history.diff.push({
          left: provider.provideTextDocumentContent(left),
          leftUri: left,
          right: provider.provideTextDocumentContent(right),
          uri: right,
          title,
        })
      },
    },
    env: {
      openExternal: (uri) => history.links.push(uri.toString()),
      clipboard: { writeText: (value) => history.copied.push(value) },
    },
    workspace: {
      registerTextDocumentContentProvider: (_, handler) => {
        provider = handler
      },
      onDidCloseTextDocument: () => {},
    },
  }
  await register(host, { subscriptions: [] }, env)
  for (const command of [
    'counter.inspect',
    'counter.compare',
    'counter.offline',
    'counter.reproduce',
    'counter.openReview',
  ]) {
    assert.ok(manifest.contributes.commands.some((c) => c.command === command))
    assert.ok(commands.has(command))
  }
  return { history, window, run: (name) => commands.get('counter.' + name)() }
}

test('#52 · extensão empacotada oferece diferenças, reprodução por SHA e atalho da revisão ativa', async (t) => {
  const f = await site(t)
  const run = await f.action('import', { report: demo[2] })
  const result = await f.owner.request(route(f, run.id))
  let requests = 0
  const root = await serve(t, (req, res) => {
    requests++
    assert.equal(req.headers.authorization, 'Bearer ' + key)
    assert.equal(req.url, '/api/inspect?ref=' + run.id)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
  })
  const env = tokenEnv(root)
  const link = root + result.reviewPath
  const terminal = await cli([link, '--json'], 1, env)
  assert.deepEqual(terminal, result)
  const e = await editor(t, env, link, save(t, demo[3]))
  await e.run('inspect')
  assert.deepEqual(e.history.errors, [])
  const view = e.history.diff[0]
  assert.match(view.left, /A\+B\+C\s+.*1200/)
  assert.match(view.right, /A\+B\+C\s+.*2500/)
  assert.match(view.right, /ABDCE.*DC.*CD/)
  assert.match(view.right, /#\/sequences\/0\/rollbacks\/1\/steps\/0/)
  assert.match(view.right, new RegExp(run.id))
  await e.run('reproduce')
  const command = e.history.copied[0]
  assert.match(command, /node cli\.mjs .*--base [a-f0-9]{40}/)
  assert.match(command, /--order ABDCE/)
  assert.match(command, /--rollback DC/)
  for (const sha of demo[2].commits) assert.ok(command.includes(sha))
  await e.run('offline')
  assert.match(e.history.diff.at(-1).right, /offline/i)
  await e.run('openReview')
  assert.deepEqual(e.history.links, [])
  e.window.activeTextEditor.document.uri = view.uri
  await e.run('openReview')
  assert.deepEqual(e.history.links, [link])
  assert.equal(requests, 2)
  assert.ok(!JSON.stringify(e.history).includes(key))
})

test('#52 · editor offline não aceita comandos do relatório nem consulta credenciais', async (t) => {
  const local = { ...sample(), rule: secret, reviewPath: 'https://remote.invalid', probe: key }
  const e = await editor(t, {}, undefined, save(t, local))
  await e.run('offline')
  assert.equal(e.history.diff.length, 1)
  await e.run('reproduce')
  await e.run('openReview')
  assert.deepEqual(e.history.links, [])
  assert.deepEqual(e.history.copied, [])
  assert.ok(!JSON.stringify(e.history).includes(key))
  assert.ok(!JSON.stringify(e.history).includes(secret))
})

test('#52 · CLI e editor rejeitam revisão trocada, link externo e falhas sem usar a resposta como comando', async (t) => {
  const f = await site(t)
  const run = await f.action('import', { report: demo[2] })
  const result = await f.owner.request(route(f, run.id))
  let body = { ...result, reviewPath: 'https://remote.invalid/' + secret }
  const root = await serve(t, (req, res) => {
    res.writeHead(body ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body ?? { error: secret }))
  })
  const env = tokenEnv(root)
  const e = await editor(t, env, run.id)
  await e.run('inspect')
  assert.equal(e.history.errors.length, 1)
  assert.equal(e.history.diff.length, 0)
  assert.equal((await cli([run.id, '--json'], 2, env)).error.code, 'invalid_response')
  body = result
  assert.equal((await cli([id, '--json'], 2, env)).error.code, 'invalid_response')
  body = null
  await e.run('inspect')
  assert.match(e.history.errors.at(-1), /expirad/i)
  assert.ok(!JSON.stringify(e.history).includes(secret))
  assert.deepEqual(e.history.links, [])
})

test(
  '#52 · PostgreSQL confere leitura por projeto, expiração e revogação a cada inspeção',
  pgOnly,
  async (t) => {
    const f = await mcpSite(t)
    const run = await f.action('import', { report: demo[2] })
    const token = await f.create('inspecao', 'read')
    const env = tokenEnv(f.root, token.key)
    const link = f.root + path(f, run)
    const panel = await f.owner.request('run?p=' + f.p.id + '&id=' + run.id)
    const live = await cli([link, '--json'], 1, env)
    assert.deepEqual(live, panel.inspection)
    assert.deepEqual(await cli(['sha:' + demo[2].commits[1], '--json'], 1, env), live)
    const e = await editor(t, env, link)
    await e.run('inspect')
    assert.match(e.history.diff[0].right, /A\+B\+C\s+.*2500/)
    const other = await f.owner.request('project', { name: 'Isolado' })
    const denied = await f.create('outra', 'read', other.id)
    const read = (key, ref = run.id, headers = {}) =>
      fetch(f.root + '/api/' + inspect(ref), { headers: { authorization: 'Bearer ' + key, ...headers } })
    assert.equal((await read(denied.key)).status, 404)
    assert.equal((await read(denied.key, run.id, { 'x-workspace': f.owner.workspace })).status, 400)
    for (const invalid of [(await f.action('key')).key, (await f.action('mcpkey')).key])
      assert.equal((await read(invalid, run.id, { cookie: f.owner.cookie })).status, 401)
    await f.admin.query(
      "UPDATE cp_items SET body=jsonb_set(body::jsonb,'{expiresAt}','\"2000-01-01T00:00:00Z\"')::text WHERE kind='mcpAgent' AND id='inspecao'",
    )
    assert.equal((await cli([run.id, '--json'], 2, env)).error.code, 'unauthorized')
    await e.run('inspect')
    assert.match(e.history.errors.at(-1), /expirad/i)
    assert.equal(e.history.diff.length, 1)
    const second = await f.create('curto', 'read')
    await f.action('mcp-token', { action: 'revoke', agent: second.agent, id: second.id })
    assert.equal((await read(second.key)).status, 401)
    assert.equal((await f.state()).usage, 1)
    assert.ok(!JSON.stringify(e.history).includes(token.key))
  },
)

test('#52 · reprodução copiada executa os SHAs no Git sem repassar o token ao teste local', async (t) => {
  const { createRepo } = await import('../example/build.mjs')
  const { scan, git } = await import('../lib/runner.mjs')
  const dir = temporary(t)
  const repo = join(dir, 'repo')
  const probe = join(dir, 'probe.mjs')
  createRepo(repo)
  const original = git(repo, 'rev-parse', 'HEAD')
  const report = scan({
    repo,
    base: 'main',
    branches: ['stream'],
    orders: ['A'],
    rollbacks: ['A'],
    rule: 'Valor',
    unit: 'unidades',
    expected: 1,
    measure: () => '1',
  })
  writeFileSync(probe, 'console.log(process.env.CP_INSPECT_TOKEN ? 2 : 1)')
  const e = await editor(t, {}, undefined, save(t, report))
  await e.run('offline')
  await e.run('reproduce')
  const [exe, ...args] = e.history.copied[0].split(' ')
  assert.equal(exe, 'node')
  args[args.indexOf('--repo') + 1] = repo
  args[args.indexOf('--probe') + 1] = probe
  const result = await execute(process.execPath, args, {
    env: { PATH: process.env.PATH, CP_INSPECT_TOKEN: key },
  })
  const replay = JSON.parse(result.stdout)
  assert.deepEqual(replay.commits, report.commits)
  assert.equal(replay.sequences[0].rollbacks[0].steps[0].value, 1)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), original)
  assert.equal(git(repo, 'status', '--porcelain'), '')
})

test(
  '#52 · Check do GitHub, painel, CLI e VS Code preservam a mesma revisão após troca da ponta',
  pgOnly,
  async (t) => {
    const { isolatedPostgres } = await import('./postgres.mjs')
    const pg = await isolatedPostgres(t)
    const f = await fixture(t, await pg.connect())
    const token = await f.action('mcp-token', { action: 'create', agent: 'revisao', access: 'read' })
    const env = tokenEnv(f.root, token.key)
    await f.complete(await f.start(), 200, { 3: 2500 })
    await f.drain()
    const hash = new URL(f.checks.at(-1).details_url).hash
    const run = hash.split('/').at(-1)
    const panel = await f.owner.request('run?p=' + f.p.id + '&id=' + run)
    const current = await cli(['pr:1', '--json'], 1, env)
    assert.deepEqual(current, panel.inspection)
    assert.equal(current.reviewPath, '/' + hash)
    const e = await editor(t, env, run)
    await e.run('inspect')
    assert.match(e.history.diff[0].right, /A\+B\s+.*2500/)
    await e.run('openReview')
    assert.deepEqual(e.history.links, [f.root + '/' + hash])
    f.prs[0].head.sha = '8'.repeat(40)
    await f.pull(0, 'synchronize')
    const stale = await cli([run, '--json'], 3, env)
    assert.equal(stale.freshness, 'stale')
    assert.deepEqual(stale.revision, current.revision)
    await e.run('inspect')
    assert.match(e.history.diff.at(-1).right, /desatualizada/)
    assert.equal((await cli(['pr:1', '--json'], 2, env)).error.code, 'conflict')
  },
)

test('#52 · PostgreSQL permite comparar duas execuções sem incrementar o uso', pgOnly, async (t) => {
  const f = await mcpSite(t)
  const first = await f.action('import', { report: demo[2] })
  const second = await f.action('import', { report: demo[3] })
  const token = await f.create('comparacao', 'read')
  const env = tokenEnv(f.root, token.key)
  const args = [second.id, '--against', f.root + path(f, first), '--json']
  const pair = await cli(args, 0, env)
  assert.equal(pair.before.revision.run, first.id)
  assert.equal(pair.after.revision.run, second.id)
  assert.equal(pair.changes.length, 7)
  await f.action('mcp-token', { action: 'revoke', agent: token.agent, id: token.id })
  assert.equal((await cli(args, 2, env)).error.code, 'unauthorized')
  assert.equal((await f.state()).usage, 2)
})

test('#52 · comparar dois relatórios no VSIX e na CLI alinha ordens e retiradas sem rede', async (t) => {
  const before = save(t, { ...demo[2], token: secret })
  const after = save(t, demo[3])
  let requests = 0
  const env = tokenEnv(
    await serve(t, (_req, res) => {
      requests++
      res.end()
    }),
  )
  const args = ['--offline', after, '--against', before]
  const result = await cli([...args, '--json'], 0, env)
  verifyComparison(result.before)
  assert.equal(result.after.matrix.status, 'passed')
  assert.equal(result.sameBase, true)
  assert.equal(result.ruleVerified, false)
  assert.deepEqual(
    result.changes.map((d) => d.key),
    ['A+B+C', 'A+B+C+E', 'ABCDE/3', 'ABCDE/D/0', 'ABCDE/DC/0', 'ABDCE/D/0', 'ABDCE/DC/0'],
  )
  const change = result.changes.find((d) => d.key === 'ABDCE/D/0')
  assert.equal(change.before.value, 2500)
  assert.equal(change.after.value, 1200)
  assert.equal(change.before.evidence, '#/sequences/0/rollbacks/0/steps/0')
  assert.match(await cli(args, 0, env), /ABDCE\/D\/0.*2500.*1200/)
  const e = await editor(t, env, undefined, undefined, true)
  const files = [before, after]
  e.window.showQuickPick = async (items) => items.find((i) => i.offline)
  e.window.showOpenDialog = async () => [{ scheme: 'file', fsPath: files.shift() }]
  e.window.showInputBox = async () => assert.fail('A comparação offline não solicita token')
  await e.run('compare')
  assert.deepEqual(e.history.errors, [])
  const { left, right, title } = e.history.diff[0]
  assert.match(left, /ABDCE\/D\/0.*2500/)
  assert.match(right, /ABDCE\/D\/0.*1200/)
  assert.match(title, /7 diferenças/)
  await e.run('openReview')
  assert.equal(e.history.links.length, 0)
  assert.equal(requests, 0)
  assert.ok(!JSON.stringify(e.history).includes(secret))
})

test('#52 · reordenar planos preserva a comparação e retirar um plano deixa as etapas ausentes', async (t) => {
  const report = structuredClone(demo[3])
  const compare = () => cli(['--offline', save(t, report), '--against', save(t, demo[3]), '--json'], 0)
  report.sequences.reverse()
  for (const sequence of report.sequences) sequence.rollbacks.reverse()
  assert.deepEqual((await compare()).changes, [])
  report.sequences[0].rollbacks.shift()
  const result = await compare()
  assert.deepEqual(
    result.changes.map((d) => d.key),
    ['ABCDE/CD/0', 'ABCDE/CD/1'],
  )
  assert.ok(result.changes.every((d) => d.before && d.after === null))
})

test('#52 · comparar revisões preserva o link de cada lado e recusa a segunda leitura expirada', async (t) => {
  const f = await site(t)
  const runs = await Promise.all([demo[2], demo[3]].map((report) => f.action('import', { report })))
  const views = await Promise.all(runs.map((r) => f.owner.request(route(f, r.id))))
  views[0].freshness = 'stale'
  let expire = false
  const root = await serve(t, (req, res) => {
    const index = views.findIndex((v) => '/api/inspect?ref=' + v.revision.run === req.url)
    if (index < 0 || (expire && index === 1)) {
      res.writeHead(401)
      res.end(secret)
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(views[index]))
  })
  const env = tokenEnv(root)
  const args = [runs[1].id, '--against', runs[0].id, '--json']
  const pair = await cli(args, 3, env)
  assert.equal(pair.before.freshness, 'stale')
  assert.equal(pair.changes.length, 7)
  const e = await editor(t, env)
  e.window.showQuickPick = async (items) => items.find((i) => !i.offline)
  const refs = runs.map((r) => r.id)
  e.window.showInputBox = async () => refs.shift()
  await e.run('compare')
  assert.deepEqual(e.history.errors, [])
  const view = e.history.diff[0]
  assert.match(view.left, /desatualizada/)
  await e.run('openReview')
  e.window.activeTextEditor.document.uri = view.leftUri
  await e.run('openReview')
  assert.deepEqual(e.history.links, [root + views[1].reviewPath, root + views[0].reviewPath])
  const status = views[1].matrix.status
  views[1].matrix.status = null
  const invalid = await cli(args, 2, env)
  assert.equal(invalid.error.code, 'invalid_response')
  assert.ok(!invalid.before)
  views[1].matrix.status = status
  expire = true
  const denied = await cli(args, 2, env)
  assert.equal(denied.error.code, 'unauthorized')
  assert.ok(!denied.before)
  refs.push(...runs.map((r) => r.id))
  await e.run('compare')
  assert.equal(e.history.diff.length, 1)
  assert.match(e.history.errors.at(-1), /expirado/)
  assert.doesNotMatch(JSON.stringify(e.history), /cpm_|SENTINELA_PRIVADA/)
})

test('#52 · compara por posição e recusa outra regra ou outra dimensão', async (t) => {
  const before = save(t, sample())
  for (const other of [
    { ...sample(), unit: 'outra' },
    { ...sample(), rule: 'outra' },
    { ...sample(), expected: 0 },
    { ...sample(), branches: ['a'], rows: sample().rows.slice(0, 2) },
  ]) {
    const error = await cli(['--offline', save(t, other), '--against', before, '--json'], 2)
    assert.equal(error.error.code, 'incompatible')
  }
  const after = save(t, { ...sample(false), rows: sample(false).rows.reverse() })
  const fixed = await cli(['--offline', after, '--against', before, '--json'], 0)
  assert.equal(fixed.sameBase, null)
  assert.deepEqual(
    fixed.changes.map((d) => d.key),
    ['A+B+C'],
  )
  const gap = sample()
  gap.rows[1] = { mask: 1, value: null, error: 'not_selected' }
  const incomplete = await cli(['--offline', after, '--against', save(t, gap), '--json'], 2)
  assert.equal(incomplete.changes[0].before.reason, 'not_selected')
  assert.equal(
    (await cli(['--offline', before, '--against', after, '--json'], 1)).after.matrix.status,
    'failed',
  )
})
