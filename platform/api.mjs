import { configureVerifier, startVerification, verifierRequest } from './verification.mjs'
import { projectRequest } from './mcp.mjs'
import { configureRepairs, reviewRepair } from './repairs.mjs'
import { authorizeAgent, manageToken } from './mcp-tokens.mjs'
import { inspectRun, resolveRun } from './inspection.mjs'
import { readImpact, saveImpact } from './impact.mjs'
import { reviewMemory } from './brain/review.mjs'
import { expireIncidents, incidentPage, manageSource, receiveIncidents } from './incidents.mjs'
import { incidentBytes } from '../lib/incidents.mjs'
import { manageReplay, scheduleReplay } from './replay.mjs'
import { proposeIncident } from './incident-rules.mjs'
import { candidates } from './evidence.mjs'
import { openStore } from './store.mjs'
import { authenticate, accountAction } from './accounts.mjs'
import { github } from './github.mjs'
import { billing } from './billing.mjs'
import { runner, runnerProject, schedule, cancel } from './jobs.mjs'
import {
  aiEnv,
  state,
  workspaceInfo,
  createProject,
  configure,
  workerKey,
  createRule,
  changeRule,
  ruleImpact,
  projectPage,
  record,
  regression,
  manualAudit,
  propose,
} from './projects.mjs'
import {
  log,
  context,
  project,
  charge,
  may,
  str,
  integer,
  Problem,
  line,
  requireThat as check,
  hash,
} from './common.mjs'
import { readerKey } from './reader.mjs'
export async function body(req, limit) {
  check(Number(req.headers['content-length'] || 0) <= limit, 'Corpo grande demais.', 413)
  const pieces = []
  let n = 0
  for await (const part of req) {
    n += part.length
    check(n <= limit, 'Corpo grande demais.', 413)
    pieces.push(part)
  }
  return Buffer.concat(pieces)
}
export async function createApi(env, options = {}) {
  const store = options.store || (await openStore(env))
  const gh = github(env, store, options.fetcher),
    stripe = billing(env, store, options.stripe)
  const origin = env.APP_URL ? new URL(env.APP_URL).origin : null,
    secure = origin?.startsWith('https:')
  const prefix = secure ? '__Host-' : ''
  const cookie = prefix + 'counter'
  const previousCookie = prefix + 'contraprova'
  const attributes = 'Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '')
  const sessionCookie = (name, value) => `${name}=${value}; ${attributes}; Max-Age=${value ? 604800 : 0}`
  const limits = new Map()
  const rate = (key, max) => {
    const t = Date.now(),
      entry = limits.get(key)
    if (!entry || entry.until < t) limits.set(key, { count: 1, until: t + 60000 })
    else check(++entry.count <= max, 'Muitas tentativas. Tente em um minuto.', 429)
    if (limits.size > 10000)
      for (const [k, v] of limits) if (v.until <= t || limits.size > 15000) limits.delete(k)
  }
  const getContext = async (auth, w, pid, level = 'editor') =>
    store.tx(async (db) => {
      const ctx = await context(db, auth, w)
      may(ctx, level)
      return { ctx, p: await project(db, ctx, pid) }
    })
  async function handle(req, res, url) {
    const action = url.pathname.slice(5)
    const post = req.method === 'POST'
    check(post || req.method === 'GET', 'Método inválido.', 405)
    if (action.startsWith('hooks/incidents/')) {
      check(post, 'Use POST para entregar incidentes.', 405)
      const route =
        /^hooks\/incidents\/(opentelemetry|sentry|grafana|datadog)\/([0-9a-f]{24})(?:\/v1\/(traces|logs))?$/.exec(
          action,
        )
      check(route && (route[1] === 'opentelemetry') === Boolean(route[3]), 'Rota de incidente inválida.', 404)
      check(
        !url.search && !['x-workspace', 'x-project', 'x-agent'].some((h) => h in req.headers),
        'Escopo inválido.',
      )
      check(
        /^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') &&
          (req.headers['content-encoding'] ?? 'identity') === 'identity',
        'Envie JSON sem compressão.',
        415,
      )
      rate('incident:' + route[2], 180)
      const raw = await body(req, incidentBytes)
      return store.tx((db) => receiveIncidents(db, env, route, req.headers, raw))
    }
    const cookies = (req.headers.cookie || '').split(/;\s*/)
    const readCookie = (name) => cookies.find((s) => s.startsWith(name + '='))?.slice(name.length + 1)
    const previous = readCookie(previousCookie)
    const auth = readCookie(cookie) ?? previous ?? ''
    const w = req.headers['x-workspace']
    if (w) line(w, 24, 24)
    if (action === 'inspect') {
      check(!post, 'Use GET para inspecionar uma execução.', 405)
      const params = url.searchParams
      check(
        [...params.keys()].every((k) => ['ref', 'p'].includes(k) && params.getAll(k).length === 1),
        'Parâmetros inválidos.',
      )
      const bearer = req.headers.authorization
      rate('inspect-read:' + hash(bearer ?? auth), 120)
      return store.tx(async (db) => {
        let p
        if (bearer !== undefined) {
          // Não recorrer à sessão em caso de token inválido ou expirado.
          check(
            !params.has('p') && !['x-workspace', 'x-project', 'x-agent'].some((k) => k in req.headers),
            'Escopo inválido.',
          )
          const key = bearer.match(/^Bearer (cpm_[A-Za-z0-9_-]{43})$/)?.[1]
          const identity = key && (await authorizeAgent(db, key))
          check(identity, 'Token expirado ou inválido.', 401)
          check(identity.role !== 'handoff', 'Credencial restrita ao caso transferido.', 403)
          p = await db.get('project', identity.workspaceId, identity.projectId)
        } else {
          const ctx = await context(db, auth, w)
          may(ctx, 'viewer')
          p = await project(db, ctx, line(params.get('p'), 24, 24))
        }
        return inspectRun(db, p, await resolveRun(db, p, params.get('ref')))
      })
    }
    if (post && action === 'hooks/github') return gh.hook(await body(req, 2500000), req.headers)
    if (post && action === 'hooks/stripe')
      return stripe.hook(await body(req, 1000000), req.headers['stripe-signature'])
    const verifying = action.startsWith('verifier/')
    const worker = verifying || action.startsWith('runner/')
    if (post) {
      check(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''), 'Envie JSON.', 415)
      if (!worker) {
        // Abas abertas antes da atualização ainda enviam o cabeçalho anterior.
        const confirmation = req.headers['x-counter'] ?? req.headers['x-contraprova']
        check(confirmation === '1', 'Cabeçalho de confirmação ausente.', 403)
        check(
          !req.headers.origin || req.headers.origin === (origin || 'http://' + req.headers.host),
          'Origem não permitida.',
          403,
        )
      }
    }
    let b = {}
    if (post) {
      try {
        b = JSON.parse(await body(req, worker ? 1700000 : 350000))
      } catch (err) {
        if (err instanceof Problem) throw err
        throw new Problem(400, 'JSON inválido.')
      }
      check(b && typeof b === 'object' && !Array.isArray(b), 'Objeto inválido.')
    }
    if (verifying) {
      check(
        post && ['verifier/inspect', 'verifier/claim', 'verifier/complete'].includes(action),
        'Rota inválida.',
        404,
      )
      const key = req.headers.authorization?.match(/^Bearer (cpv_[a-zA-Z0-9_-]{43})$/)?.[1]
      check(key, 'Verificador não autorizado.', 401)
      return store.tx((db) => verifierRequest(db, key, action.split('/')[1], b))
    }
    if (worker) {
      check(
        post && ['runner/inspect', 'runner/claim', 'runner/complete', 'runner/extend'].includes(action),
        'Rota inválida.',
        404,
      )
      const key = req.headers.authorization?.match(/^Bearer (cp_[a-zA-Z0-9_-]{43})$/)?.[1]
      check(key, 'Executor não autorizado.', 401)
      if (action === 'runner/inspect') {
        const p = await store.tx((db) => runnerProject(db, key))
        rate('inspect:' + p.id, 20)
        const remote = p.github ? await gh.diagnose(p) : null
        // Nenhuma consulta externa dentro do bloqueio. A chave pode ter mudado nesse intervalo.
        await store.tx(async (db) => {
          const current = await runnerProject(db, key)
          check(
            current.id === p.id &&
              current.w === p.w &&
              current.base === p.base &&
              current.github?.install === p.github?.install &&
              current.github?.repoId === p.github?.repoId &&
              current.github?.repo === p.github?.repo,
            'Projeto alterado durante a verificação. Repita o diagnóstico.',
            409,
          )
        })
        return { protocol: 1, base: p.base, repo: p.github?.repo ?? null, project: p.id, sha: remote?.sha }
      }
      return store.tx((db) => runner(db, key, action.split('/')[1], b, env))
    }
    if (!post && action === 'session') {
      return store.tx(async (db) => {
        const setup = !(await db.count('user', ''))
        let c = null
        if (auth)
          try {
            c = await context(db, auth, w)
          } catch (e) {
            if (!(e instanceof Problem)) throw e
          }
        return {
          setup,
          configured: !!(env.SETUP_CODE?.length >= 16),
          open: env.OPEN_SIGNUP === '1',
          name: c?.actor,
          workspace: c?.ws.id,
        }
      })
    }
    if (post && ['login', 'signup', 'logout', 'password'].includes(action)) {
      if (action !== 'logout') {
        rate('auth', 90)
        rate('account:' + hash(String(b.name).toLowerCase()), 10)
      }
      const result = await authenticate(store, env, action, b, auth)
      const updated = [sessionCookie(cookie, result.cookie)]
      if (previous !== undefined) updated.push(sessionCookie(previousCookie, ''))
      res.setHeader('Set-Cookie', updated)
      return result.body
    }
    rate(hash(auth), 180)
    const pid = url.searchParams.get('p') || b.project
    if (pid) line(pid, 24, 24)
    if (!post) {
      return store.tx(async (db) => {
        const ctx = await context(db, auth, w)
        if (action === 'state') return state(db, ctx, pid, env)
        if (action === 'billing') {
          may(ctx, 'owner')
          return workspaceInfo(ctx)
        }
        const p = await project(db, ctx, pid)
        if (action === 'incidents') return incidentPage(db, ctx, p, url.searchParams.get('cursor'))
        if (action === 'memory') {
          const query = Object.fromEntries(url.searchParams)
          delete query.p
          if ('limit' in query) query.limit = Number(query.limit)
          if (query.history === 'true' || query.history === 'false') query.history = query.history === 'true'
          return reviewMemory(db, p, query)
        }
        if (action === 'impact') {
          const query = Object.fromEntries(url.searchParams)
          delete query.p
          for (const key of ['limit', 'offset']) if (key in query) query[key] = Number(query[key])
          return readImpact(db, p, query, { includeFiles: true })
        }
        if (action === 'rule-impact') {
          may(ctx, 'owner')
          return ruleImpact(db, p, line(url.searchParams.get('ruleId'), 24, 24))
        }
        if (action === 'proofs') return candidates(db, p, url.searchParams)
        if (['findings', 'open', 'jobs'].includes(action)) {
          const kind = { findings: 'finding', open: 'open', jobs: 'job' }[action]
          return projectPage(db, p, kind, url.searchParams.get('cursor'))
        }
        if (action === 'history') {
          const offset = integer(Number(url.searchParams.get('offset') || 0), 0, 10000000)
          return (await db.list('run', p.id, 60, offset)).map(({ report, ...rest }) => rest)
        }
        if (action === 'run') {
          const row = await db.get('run', p.id, line(url.searchParams.get('id'), 24))
          check(row, 'Execução inexistente.', 404)
          if (db.runDecisions) row.decisions = await db.runDecisions(p, row)
          row.inspection = await inspectRun(db, p, row)
          if (row.inspection.revision.case) {
            const issue = await db.get('finding', p.id, row.inspection.revision.case)
            if (issue?.lastRun === row.id) row.finding = issue
          }
          if (row.job) {
            const job = await db.get('job', p.id, row.job)
            if (job?.checks && job.runs?.includes(row.id))
              row.check = {
                status: job.status,
                invalidated: job.invalidated,
                note: job.note,
                ...(job.checks.group && { group: job.checks.group.sha }),
              }
          }
          return row
        }
        throw new Problem(404, 'Rota desconhecida.')
      })
    }
    if (action === 'connect') return gh.connect(auth, w, pid, b)
    if (action === 'repair-review') {
      const approval = await store.tx(async (db) => {
        const ctx = await context(db, auth, w)
        return reviewRepair(db, ctx, await project(db, ctx, pid), b, env.ENCRYPTION_KEY)
      })
      return approval ? gh.publishRepair(approval) : { status: 'rejected' }
    }
    if (action === 'github-check') {
      const { ctx, p } = await getContext(auth, w, pid, 'owner')
      rate('github-check:' + ctx.user, 10)
      const result = await gh.diagnose(p)
      const current = (await getContext(auth, w, pid, 'owner')).p
      check(
        current.github?.install === p.github.install &&
          current.github?.repoId === p.github.repoId &&
          current.github?.repo === p.github.repo &&
          current.base === p.base,
        'O vínculo mudou. Confira o projeto e repita.',
        409,
      )
      return result
    }
    if (action === 'billing') return stripe.start(auth, w, b)
    if (action === 'generate') {
      const { ctx, p } = await getContext(auth, w, pid)
      rate('ai:' + ctx.user, 6)
      const prompt = str(b.prompt, 16000)
      check(
        p.aiSecret || aiEnv(env, ctx.ws)[p.provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'],
        'Configure uma chave de IA no projeto.',
        409,
      )
      await store.tx((db) => charge(db, ctx.ws))
      return propose(store, env, p, ctx.actor, prompt, options.fetcher, 'Painel')
    }
    return store.tx(async (db) => {
      const ctx = await context(db, auth, w)
      if (['invite', 'join', 'remove', 'role'].includes(action)) return accountAction(db, ctx, action, b)
      if (action === 'project') return createProject(db, ctx, b)
      may(ctx)
      const p = await project(db, ctx, pid)
      switch (action) {
        case 'incident-rule':
          return proposeIncident(db, ctx, p, b, env, createRule)
        case 'replay-source':
          return manageReplay(db, ctx, p, b, env)
        case 'replay':
          return scheduleReplay(db, ctx, p, b)
        case 'incident-source':
          return manageSource(db, ctx, p, b, env)
        case 'impact':
          return saveImpact(db, p, ctx.actor, b.index)
        case 'settings':
          return configure(db, ctx, p, b, env)
        case 'verifier-key':
          return configureVerifier(db, ctx, p, b)
        case 'repair-verify':
          return startVerification(db, ctx, p, b)
        case 'repair-policy':
          return configureRepairs(db, ctx, p, b, env)
        case 'mcp-token':
          return manageToken(db, ctx, p, b)
        case 'mcpkey':
          return readerKey(db, ctx, p, b.revoke === true)
        case 'key':
          return workerKey(db, ctx, p, b.revoke === true)
        case 'disconnect':
          may(ctx, 'owner')
          return gh.disconnect(db, p, ctx.actor)
        case 'rule': {
          let extra = {}
          if (b.supersedes) {
            const prev = await db.get('rule', p.id, line(b.supersedes, 24))
            check(prev, 'Versão original inexistente.', 404)
            extra = { supersedes: prev.id }
          }
          return createRule(db, p, ctx.actor, b, extra)
        }
        case 'decide':
          return changeRule(db, ctx, p, b)
        case 'audit':
          return manualAudit(db, ctx, p, b)
        case 'job-preview':
        case 'job':
          return schedule(db, p, ctx, b, action === 'job-preview')
        case 'cancel':
          return cancel(db, p, ctx, b)
        case 'regression':
          return regression(db, ctx, p, b)
        case 'import': {
          await charge(db, ctx.ws)
          return record(db, p, ctx.actor, {
            report: b.report,
            ruleId: b.ruleId,
            agents: b.agents,
            totalCents: b.totalCents,
            repairCents: b.repairCents,
          })
        }
        default:
          throw new Problem(404, 'Rota desconhecida.')
      }
    })
  }
  let timer,
    busy = false
  let retentionTimer
  if (!options.noTimer) {
    const sweep = () =>
      store.tx(expireIncidents).catch(() => console.error('Falha na expiração de incidentes.'))
    await sweep()
    retentionTimer = setInterval(sweep, 3600000)
    retentionTimer.unref()
  }
  if (env.GITHUB_APP_ID && !options.noTimer) {
    timer = setInterval(async () => {
      if (busy) return
      busy = true
      try {
        for (let i = 0; i < 5; i++) if (!(await gh.tick())) break
      } catch {
        console.error('Falha temporária na fila GitHub.')
      } finally {
        busy = false
      }
    }, 5000)
    timer.unref()
  }
  return {
    store,
    handle,
    github: gh,
    projectRequest: (key, msg, examples) => projectRequest(store, key, msg, examples, env.ENCRYPTION_KEY),
    async close() {
      clearInterval(timer)
      clearInterval(retentionTimer)
      await store.close()
    },
  }
}
