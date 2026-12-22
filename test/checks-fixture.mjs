import assert from 'node:assert/strict'
import { generateKeyPairSync, createHmac } from 'node:crypto'
import { site, rule } from './helpers.mjs'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})
const shared = { installation: { id: 2 }, repository: { id: 3, full_name: 'org/fixture' } }
export const oldBase = 'a'.repeat(40),
  newBase = 'b'.repeat(40)

export async function fixture(t, store) {
  const secret = 'somente-no-simulador'
  const env = {
    APP_URL: 'https://counter.example',
    GITHUB_PRIVATE_KEY: privateKey,
    GITHUB_APP_ID: '111',
    GITHUB_WEBHOOK_SECRET: secret,
  }
  const prs = [1, 2].map((number) => ({
    number,
    title: 'Mudança ' + number,
    state: 'open',
    draft: false,
    user: { login: 'teste' },
    labels: [],
    head: { repo: { id: 3 }, sha: String(number).repeat(40) },
    base: { ref: 'main', sha: oldBase },
    changed_files: 1,
  }))
  let proof
  const calls = [],
    checks = [],
    remote = { base: oldBase }
  function move(sha = newBase) {
    remote.base = sha
    for (const pr of prs) pr.base.sha = sha
  }
  const reply = (data) => Response.json(data)
  const fetcher = async (url, options) => {
    const path = new URL(url).pathname
    calls.push([options.method, path])
    const custom = await remote.respond?.(path, options)
    if (custom) return custom
    if (path.endsWith('/installation'))
      return reply({
        id: 2,
        permissions: { checks: 'write', metadata: 'read', contents: 'read', pull_requests: 'read' },
        events: ['push', 'pull_request'],
        ...remote.installation,
      })
    if (path.endsWith('/access_tokens')) return reply({ token: 'fixture' })
    if (path === '/repos/org/fixture')
      return reply({ id: 3, full_name: 'org/fixture', default_branch: 'main' })
    if (path.endsWith('connect.txt'))
      return reply({ type: 'file', encoding: 'base64', content: Buffer.from(proof).toString('base64') })
    if (remote.failRead && options.method === 'GET') return new Response(null, { status: 503 })
    if (path.includes('/git/ref/heads/'))
      return reply({ ref: 'refs/heads/main', object: { type: 'commit', sha: remote.base } })
    if (path.endsWith('/files')) {
      const files = remote.files?.[path.split('/').at(-2)] ?? [{ filename: 'a.js', patch: '+const a=1' }]
      const offset = (Number(new URL(url).searchParams.get('page') || 1) - 1) * 100
      return reply(files.slice(offset, offset + 100))
    }
    if (path.endsWith('/pulls'))
      return reply(remote.list ?? prs.filter((pr) => pr.state === 'open' && pr.base.ref === 'main'))
    if (path.includes('/pulls/')) {
      const number = Number(path.split('/').pop())
      const pr = prs.find((p) => p.number === number)
      if (remote.pullStatus?.[number]) return new Response(null, { status: remote.pullStatus[number] })
      return pr ? reply(pr) : new Response(null, { status: 404 })
    }
    if (path.includes('/check-runs')) {
      if (options.method === 'GET') {
        const name = new URL(url).searchParams.get('check_name')
        const matches = checks.filter((c) => c.head_sha && c.name === name)
        return reply({ total_count: matches.length, check_runs: matches })
      }
      const body = JSON.parse(options.body)
      const id =
        options.method === 'POST'
          ? 100 + checks.filter((x) => x.head_sha).length
          : Number(path.split('/').pop())
      checks.push({ ...body, id, app: { id: 111 }, observedAt: performance.now() })
      if (body.conclusion === 'success') await remote.duringSuccess?.()
      if (remote.loseCreate && options.method === 'POST') {
        remote.loseCreate = false
        throw Error('Resposta perdida')
      }
      return reply({ id })
    }
    throw Error('Rota inesperada ' + path)
  }
  const s = await site(t, {
    env,
    fetcher,
    ...(store ? { store: { tx: store.tx, close: async () => {} } } : {}),
  })
  const { owner, state, action, api } = s
  proof = (await state()).proof
  await action('connect', { repo: 'org/fixture' })
  const { id: ruleId } = await action('rule', rule)
  await action('decide', { ruleId, status: 'approved' })
  const { key } = await action('key')
  const send = (type, body, delivery) =>
    owner.request('hooks/github', body, 200, {
      'x-github-event': type,
      ...(delivery && { 'x-github-delivery': delivery }),
      'x-hub-signature-256':
        'sha256=' + createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex'),
    })
  const pull = (which = 0, event = 'opened', changes) =>
    send('pull_request', {
      ...shared,
      action: event,
      number: prs[which].number,
      pull_request: prs[which],
      changes,
    })
  const push = (after = newBase, before = oldBase, ref = 'refs/heads/main') =>
    send('push', { ...shared, ref, before, after })
  const runner = (op, body, code = 200) =>
    owner.request('runner/' + op, body, code, { authorization: 'Bearer ' + key })
  const claim = () => runner('claim', {})
  const complete = (job, code = 200, values = {}) => {
    const report = {
      format: 'counter/1',
      ...(job.handoff && { repeat: job.handoff.repeat }),
      adapter: 'd'.repeat(64),
      rule: rule.name,
      unit: rule.unit,
      expected: 1200,
      branches: job.heads.map((h) => (h.members ? 'Fila de merge' : 'PR ' + h.pr)),
      commits: [job.base, ...job.heads.map((h) => h.sha)],
      rows: Array.from({ length: 2 ** job.heads.length }, (_, mask) => ({
        mask,
        value: values[mask] ?? 1200,
      })),
    }
    const reports = job.rules.map((r) =>
      r.id === ruleId
        ? report
        : {
            ...report,
            rule: r.name,
            unit: r.unit,
            expected: r.expected,
            rows: report.rows.map(({ mask }) => ({ mask, value: r.expected })),
          },
    )
    return runner('complete', { id: job.id, lease: job.lease, reports }, code)
  }
  const drain = async () => {
    for (let i = 0; i < 16; i++) if (!(await api.github.tick())) return
    assert.fail('Fila não convergiu')
  }
  const start = async () => {
    await pull()
    await drain()
    const job = await claim()
    assert.equal(job.heads.length, 2)
    return job
  }
  return {
    ...s,
    ruleId,
    calls,
    checks,
    prs,
    fetcher,
    send,
    move,
    push,
    pull,
    start,
    runner,
    complete,
    claim,
    drain,
    remote,
  }
}
