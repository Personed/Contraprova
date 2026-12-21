import test from 'node:test'
import assert from 'node:assert/strict'
import { isolatedPostgres, pgOnly } from './postgres.mjs'
import { github } from '../platform/github.mjs'
import { fixture, oldBase, newBase } from './checks-fixture.mjs'

for (const when of ['durante a medição', 'depois de complete', 'sem webhook']) {
  test('#3 · base mudou ' + when, async (t) => {
    const f = await fixture(t)
    const job = await f.start()
    if (when !== 'durante a medição') await f.complete(job)
    f.move()
    if (when !== 'sem webhook') {
      assert.ok((await f.push()).ok)
      assert.ok((await f.push()).duplicate)
    }
    if (when === 'durante a medição') await f.complete(job, 409)
    await f.drain()
    assert.equal(
      f.checks.some((c) => c.conclusion === 'success'),
      false,
    )
    assert.equal(f.checks.filter((c) => c.head_sha).length, 2)
    const next = await f.claim()
    assert.equal(next.base, newBase)
    assert.ok((await f.claim()).idle)
    await f.complete(next)
    assert.ok((await f.complete(next)).duplicate)
    await f.drain()
    assert.deepEqual(
      f.checks.filter((c) => c.conclusion === 'success').map((c) => c.id),
      [101],
    )
    assert.equal((await f.state()).usage, 2)
  })
}

test('#3 · um push alheio e a reentrega não duplicam Check, execução ou consumo', async (t) => {
  const f = await fixture(t)
  const job = await f.start()
  assert.ok((await f.push(newBase, oldBase, 'refs/heads/other')).ignored)
  assert.ok((await f.pull()).duplicate)
  await f.complete(job)
  f.calls.length = 0
  await f.drain()
  assert.ok(f.calls.some(([, p]) => p.endsWith('/pulls/1')))
  assert.ok(f.calls.some(([, p]) => p.endsWith('/pulls/2')))
  assert.ok(f.calls.some(([, p]) => p.endsWith('/git/ref/heads/main')))
  assert.equal(f.checks.length, 2)
  assert.equal(f.checks[1].conclusion, 'success')
  assert.equal((await f.state()).usage, 1)
})

for (const [label, change, notified = true] of [
  [
    'SHA do alvo',
    async (f) => {
      f.prs[0].head.sha = 'e'.repeat(40)
    },
    false,
  ],
  [
    'repositório do participante',
    async (f) => {
      f.prs[1].head.repo.id = 34
    },
    false,
  ],
  [
    'SHA participante',
    async (f) => {
      f.prs[1].head.sha = 'f'.repeat(40)
    },
    false,
  ],
  [
    'rascunho',
    async (f) => {
      f.prs[1].draft = true
      await f.pull(1, 'converted_to_draft')
    },
  ],
  [
    'fechamento',
    async (f) => {
      f.prs[1].state = 'closed'
      await f.pull(1, 'closed')
    },
  ],
  [
    'troca de base',
    async (f) => {
      f.prs[1].base.ref = 'dev'
      await f.pull(1, 'edited', { base: { ref: { from: 'main' } } })
    },
  ],
  [
    'política A → B → A',
    async (f) => {
      await f.action('settings', { blockAudit: false })
      await f.action('settings', { blockAudit: true })
    },
  ],
  [
    'regra arquivada',
    async (f) => {
      await f.action('decide', { ruleId: f.ruleId, status: 'archived' })
    },
  ],
  [
    'referência do projeto',
    async (f) => {
      await f.action('settings', { base: 'dev' })
    },
  ],
  [
    'PR principal fechado',
    async (f) => {
      f.prs[0].state = 'closed'
    },
    false,
  ],
]) {
  for (const phase of ['durante a medição', 'antes de publicar', 'durante o PATCH']) {
    test('#3 · ' + label + ' ' + phase, async (t) => {
      const f = await fixture(t)
      const job = await f.start()
      if (phase === 'durante a medição') await change(f)
      await f.complete(job, phase === 'durante a medição' && notified ? 409 : 200)
      if (phase === 'antes de publicar') await change(f)
      if (phase === 'durante o PATCH') f.remote.duringSuccess = () => change(f)
      await f.drain()
      const old = f.checks.filter((c) => c.id === 100)
      assert.equal(
        old.some((c) => c.conclusion === 'success'),
        phase === 'durante o PATCH',
      )
      assert.equal(old.at(-1).conclusion, 'action_required')
      const state = await f.state()
      assert.ok(state.jobs.filter((j) => j.status === 'waiting').length <= 1)
      assert.ok(state.usage <= 2)
    })
  }
}

test('#3 · mudança durante PATCH exige invalidação corretiva e apenas uma nova análise', async (t) => {
  const f = await fixture(t)
  await f.complete(await f.start())
  f.remote.duringSuccess = async () => {
    f.move()
    delete f.remote.duringSuccess
  }
  await f.drain()
  const old = f.checks.filter((c) => c.id === 100)
  assert.deepEqual(
    old.map((c) => c.conclusion),
    [undefined, 'success', 'action_required'],
  )
  const elapsed = old[2].observedAt - old[1].observedAt
  t.diagnostic(
    'Intervalo simulado entre sucesso e invalidação com fila contínua de ' + elapsed.toFixed(2) + ' ms',
  )
  assert.equal((await f.claim()).base, newBase)
  assert.ok((await f.claim()).idle)
})

test(
  '#3 · PostgreSQL, uma resposta antiga após nova geração não substitui o Check novo',
  pgOnly,
  async (t) => {
    const { connect } = await isolatedPostgres(t)
    const f = await fixture(t, await connect())
    const second = github(f.env, await connect(), f.fetcher)
    await f.complete(await f.start())
    let sent = false
    f.remote.duringSuccess = async () => {
      if (sent) return
      sent = true
      f.move()
      await f.push()
      for (let i = 0; i < 6; i++) if (!(await second.tick())) break
      const job = await f.claim()
      assert.equal(job.base, newBase)
      await f.complete(job)
      await second.tick()
    }
    await f.drain()
    assert.ok(sent)
    assert.equal(f.checks.filter((c) => c.id === 100).at(-1).conclusion, 'action_required')
    assert.equal(f.checks.filter((c) => c.id === 101).at(-1).conclusion, 'success')
    assert.equal((await f.state()).usage, 2)
  },
)

test('#3 · indisponibilidade da leitura nunca autoriza sucesso, nem após retentativas', async (t) => {
  const f = await fixture(t)
  const job = await f.start()
  await f.complete(job)
  f.remote.failRead = true
  for (let i = 0; i < 4; i++) await f.api.github.tick(Date.now() + i * 300000)
  assert.equal(
    f.checks.some((c) => c.conclusion === 'success'),
    false,
  )
  assert.equal(f.checks.at(-1).conclusion, 'action_required')
  const state = await f.state()
  assert.equal(state.usage, 1)
  assert.ok(state.activity.some((a) => a.event.includes('3 tentativas')))
})

test('#3 · uma retentativa após a atualização recupera o Check com o nome anterior', async (t) => {
  const f = await fixture(t)
  f.remote.loseCreate = true
  await f.pull()
  await f.api.github.tick()
  assert.equal(f.checks[0].name, 'Counter')
  f.checks[0].name = 'Contraprova'
  await f.api.github.tick(Date.now() + 300000)
  assert.equal(f.checks.filter((c) => c.head_sha).length, 1)
  assert.ok((await f.claim()).id)
  assert.equal((await f.state()).usage, 1)
})

test('#3 · recuperar resposta perdida do POST sem recriar Check ou cobrar outra vez', async (t) => {
  const f = await fixture(t)
  f.remote.loseCreate = true
  await f.pull()
  await f.api.github.tick()
  await f.api.github.tick(Date.now() + 300000)
  assert.equal(f.checks.filter((c) => c.head_sha).length, 1)
  const job = await f.claim()
  assert.ok(job.id)
  await f.complete(job)
  const state = await f.state()
  const publication = await f.api.store.tx((db) => db.get('task', '', job.id))
  assert.deepEqual(publication.checks, state.jobs[0].checks)
  const c = publication.checks
  assert.equal(c.base, oldBase)
  assert.equal(c.ref, 'main')
  assert.equal(c.repoId, 3)
  assert.ok(c.generation > 0)
  assert.deepEqual(
    c.heads.map((h) => [h.pr, h.sha]),
    job.heads.map((h) => [h.pr, h.sha]),
  )
  assert.deepEqual(c.rules, [f.ruleId])
  assert.ok(c.policy)
  assert.equal(state.usage, 1)
})

test('#3 · invalidar sucesso já publicado e reunir pushes em uma única atualização', async (t) => {
  const f = await fixture(t)
  await f.complete(await f.start())
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  f.move()
  await f.push()
  f.move(oldBase)
  await f.push(oldBase, newBase)
  await f.drain()
  assert.equal(f.checks.filter((c) => c.id === 100).at(-1).conclusion, 'action_required')
  assert.equal(f.checks.filter((c) => c.head_sha).length, 2)
  const next = await f.claim()
  assert.equal(next.base, oldBase)
  assert.ok((await f.claim()).idle)
  const { usage, jobs } = await f.state()
  assert.equal(usage, 2)
  assert.ok(jobs[0].checks.generation > jobs[1].checks.generation)
})

test('#3 · push atrasado já incorporado por uma releitura não gera nova cobrança', async (t) => {
  const f = await fixture(t)
  await f.complete(await f.start())
  f.move()
  await f.drain()
  const next = await f.claim()
  assert.equal(next.base, newBase)
  await f.push()
  await f.drain()
  assert.equal((await f.state()).usage, 2)
  assert.ok((await f.claim()).idle)
  await f.complete(next)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
})

test(
  '#3 · no upgrade, cancelar o trabalho sem geração e solicitar uma única reanálise',
  pgOnly,
  async (t) => {
    const { connect, admin } = await isolatedPostgres(t)
    const first = await connect()
    const f = await fixture(t, first)
    const job = await f.start()
    await first.tx(async (db) => {
      const legacy = await db.get('job', f.p.id, job.id)
      legacy.checks = { repoId: 3, checkId: 100, blocking: false }
      await db.put('job', f.p.id, job.id, legacy)
      await db.remove('checkBatch', f.p.id, '1')
    })
    await admin.query('UPDATE cp_version SET version=1')
    await connect()
    await connect()
    await f.drain()
    const jobs = (await f.state()).jobs
    assert.equal(jobs.find((j) => j.id === job.id).status, 'canceled')
    assert.equal(jobs.filter((j) => j.status === 'waiting').length, 1)
    assert.equal(f.checks.filter((c) => c.id === 100).at(-1).conclusion, 'action_required')
    await f.complete(job, 409)
  },
)

test('#3 · uma leitura incompleta da base nunca autoriza aprovação', async (t) => {
  const f = await fixture(t)
  await f.complete(await f.start())
  f.remote.base = newBase
  await f.drain()
  assert.equal(
    f.checks.some((c) => c.conclusion === 'success'),
    false,
  )
  f.move()
  await f.api.github.tick(Date.now() + 90000)
  await f.drain()
  assert.equal((await f.claim()).base, newBase)
})

test('#3 · um push anterior a uma base já validada não invalida o Check atual nem cobra de novo', async (t) => {
  const f = await fixture(t)
  await f.complete(await f.start())
  await f.drain()
  const latest = 'c'.repeat(40)
  f.move(latest)
  await f.push(latest, newBase)
  await f.drain()
  const next = await f.claim()
  assert.equal(next.base, latest)
  await f.complete(next)
  await f.drain()
  const count = f.checks.length
  await f.push(newBase, oldBase)
  await f.drain()
  assert.equal((await f.state()).usage, 2)
  assert.equal(f.checks.length, count)
  assert.equal(f.checks.at(-1).conclusion, 'success')
  assert.ok((await f.claim()).idle)
})

test('#3 · leitura contraditória do alvo na lista de PRs suspende o sucesso até nova confirmação', async (t) => {
  const f = await fixture(t)
  await f.complete(await f.start())
  f.remote.list = structuredClone(f.prs)
  f.remote.list[0].head.sha = 'f'.repeat(40)
  await f.drain()
  assert.equal(
    f.checks.some((c) => c.conclusion === 'success'),
    false,
  )
  delete f.remote.list
  await f.api.github.tick(Date.now() + 90000)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  assert.equal((await f.state()).usage, 1)
})

test('#5 · PR vizinho divergente tem escopo explícito e só bloqueia lote obrigatório', async (t) => {
  for (const mode of ['batch', 'individual']) {
    const f = await fixture(t)
    if (mode === 'individual') await f.action('settings', { checkScope: mode })
    const job = await f.start()
    const answer = await f.complete(job, 200, { 2: 2500 })
    await f.drain()
    assert.equal(answer.status, mode === 'batch' ? 'failed' : 'passed')
    const check = f.checks.at(-1)
    assert.equal(check.conclusion, mode === 'batch' ? 'failure' : 'success')
    assert.match(check.output.summary, /PR #1 individual · passou/)
    assert.match(check.output.summary, /Outros mínimos · #2/)
    assert.match(check.output.summary, /Diff auditado · PR #1/)
    assert.match(check.output.summary, mode === 'batch' ? /#2 obrigatório/ : /#2 exploratório/)
    assert.equal((await f.state()).runs[0].summary.status, 'failed')
  }
})

test('#5 · a troca de política invalida a geração publicada e exige nova medição', async (t) => {
  const f = await fixture(t)
  const before = await f.start()
  await f.complete(before)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
  await f.action('settings', { checkScope: 'individual' })
  await f.drain()
  assert.equal(f.checks.filter((c) => c.id === 100).at(-1).conclusion, 'action_required')
  const after = await f.claim()
  assert.notEqual(after.id, before.id)
  await f.complete(after, 200, { 3: 2500 })
  await f.drain()
  const published = f.checks.at(-1)
  assert.equal(published.conclusion, 'success')
  assert.match(published.output.summary, /Mínimos com o alvo · #1\+#2/)
  assert.equal(
    published.details_url,
    'https://counter.example/#execucoes/' + f.p.id + '/' + (await f.state()).runs[0].id,
  )
})

test('#5 · cinco participantes com lista parcial e diff incompleto não recebem cobertura total', async (t) => {
  const f = await fixture(t)
  for (let number = 3; number <= 6; number++) {
    const pr = structuredClone(f.prs[0])
    pr.number = number
    pr.head.sha = String(number).repeat(40)
    f.prs.push(pr)
  }
  f.prs[0].changed_files = 2
  await f.action('settings', { checkScope: 'individual' })
  await f.pull()
  await f.drain()
  const job = await f.claim()
  assert.equal(job.heads.length, 5)
  await f.complete(job, 200, { 7: 2000 })
  await f.drain()
  const check = f.checks.at(-1)
  assert.equal(check.conclusion, 'failure')
  assert.match(check.output.summary, /fora da matriz #6/)
  assert.match(check.output.summary, /1 pendente/)
  assert.match(check.output.summary, /Mínimos com o alvo · #1\+#2\+#3/)
  assert.match(check.output.summary, /31\/32/)
})

test('#19 · diagnóstico da instalação confere autorizações e base sem reservar trabalho', async (t) => {
  const f = await fixture(t)
  const link = await f.action('github-check')
  assert.equal(link.sha, oldBase)
  assert.equal((await f.runner('inspect', {})).sha, oldBase)
  const { code } = await f.action('invite', { role: 'viewer' })
  const reader = f.browser()
  await reader.signup('observador', code)
  await reader.request('github-check', { project: f.p.id }, 403)
  for (const installation of [
    { permissions: { checks: 'read' } },
    { events: ['push'] },
    { suspended_at: '2026-12-01' },
    { id: 7 },
  ]) {
    f.remote.installation = installation
    await f.action('github-check', {}, 409)
    await f.runner('inspect', {}, 409)
  }
  f.remote.installation = {}
  f.move()
  assert.equal((await f.action('github-check')).sha, newBase)
  assert.equal((await f.state()).usage, 0)
  assert.equal(f.checks.length, 0)
})

test(
  '#23 · retenção limpa sessões, convites e eventos antigos sem apagar casos ou provas',
  pgOnly,
  async (t) => {
    const pg = await isolatedPostgres(t)
    const store = await pg.connect()
    const f = await fixture(t, store)
    const days = 86400000
    const kinds = [
      ['session', 7],
      ['invite', 1],
      ['githubEvent', 30],
    ]
    await store.tx(async (db) => {
      for (const [kind, limit] of kinds) {
        await db.put(kind, '', 'old', { test: true }, Date.now() - (limit + 1) * days)
        await db.put(kind, '', 'recent', { test: true }, Date.now() - (limit - 0.5) * days)
      }
      for (const k of ['finding', 'run'])
        await db.put(k, 'archive', 'saved', { id: 'saved' }, Date.now() - 365 * days)
    })
    await f.action('invite', { role: 'viewer' })
    await f.browser().signup('temporario')
    await f.pull()
    await store.tx(async (db) => {
      for (const [kind] of kinds) {
        assert.equal(await db.get(kind, '', 'old'), null, kind)
        assert.ok(await db.get(kind, '', 'recent'), kind)
      }
      for (const k of ['finding', 'run']) assert.ok(await db.get(k, 'archive', 'saved'))
    })
  },
)
