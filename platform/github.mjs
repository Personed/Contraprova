import { createHmac, sign } from 'node:crypto'
import {
  token,
  now,
  may,
  hash,
  equal,
  log,
  line,
  integer,
  remote,
  charge,
  requireThat as check,
  Problem,
  cleanProject,
  project,
  context,
} from './common.mjs'
import { approved, propose } from './projects.mjs'
import { audit, auditBlocks } from '../lib/audit.mjs'
import { enqueue, ref, outcome } from './jobs.mjs'
const encode = (v) => Buffer.from(JSON.stringify(v)).toString('base64url')
function appJwt(e) {
  const sec = Math.floor(Date.now() / 1000)
  const base =
    encode({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    encode({ iat: sec - 60, exp: sec + 480, iss: e.GITHUB_APP_ID })
  return (
    base +
    '.' +
    sign('RSA-SHA256', Buffer.from(base), e.GITHUB_PRIVATE_KEY.replaceAll('\\n', '\n')).toString('base64url')
  )
}
function nameOf(v) {
  const s = line(v, 180)
  check(
    /^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(s) && !s.endsWith('/..') && !s.endsWith('/.'),
    'Use proprietário/repositório.',
  )
  return s.toLowerCase()
}
const summarize = (pr) => ({
  pr: integer(pr.number, 1),
  sha: ref(pr.head.sha),
  author: line(pr.user.login, 80),
  agent: line(
    pr.labels
      ?.find((l) => /^agent:/.test(l.name))
      ?.name.slice(6)
      .trim() || pr.user.login,
    85,
  ),
})
const safe = (s) => s.replace(/[<>\x60]/g, '').slice(0, 6000)
export function github(env, store, fetcher = fetch) {
  const ready = () =>
    check(
      env.GITHUB_APP_ID && env.GITHUB_PRIVATE_KEY && env.GITHUB_WEBHOOK_SECRET,
      'Configure as credenciais do GitHub App.',
      409,
    )
  const api = async (path, key, method = 'GET', data) => {
    const res = await remote(fetcher, 'https://api.github.com' + path, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: 'Bearer ' + key,
        'X-GitHub-Api-Version': '2022-11-28',
        'user-agent': 'Contraprova',
        'content-type': 'application/json',
      },
      body: data ? JSON.stringify(data) : undefined,
    })
    check(
      res.ok,
      'GitHub respondeu ' + res.status + '. Confira instalação, permissões e vínculo na branch padrão.',
      502,
    )
    return res.status === 204 ? {} : res.json()
  }
  const installation = async (install, repoId) =>
    (
      await api(
        '/app/installations/' + integer(install, 1) + '/access_tokens',
        appJwt(env),
        'POST',
        repoId ? { repository_ids: [repoId] } : {},
      )
    ).token
  async function connect(auth, w, pid, b) {
    ready()
    const p = await store.tx(async (db) => {
      const c = await context(db, auth, w)
      may(c, 'owner')
      return project(db, c, pid)
    })
    const repo = nameOf(b.repo)
    const inst = await api('/repos/' + repo + '/installation', appJwt(env))
    const access = await installation(inst.id)
    const info = await api('/repos/' + repo, access)
    check(nameOf(info.full_name) === repo, 'Nome do repositório divergente.')
    const file = await api(
      '/repos/' + repo + '/contents/.contraprova/connect.txt?ref=' + encodeURIComponent(info.default_branch),
      access,
    )
    check(
      file.type === 'file' &&
        file.encoding === 'base64' &&
        Buffer.from(file.content, 'base64').toString().trim() === p.proof,
      'Código de vínculo ausente na branch padrão.',
      403,
    )
    return store.tx(async (db) => {
      const c = await context(db, auth, w)
      may(c, 'owner')
      const curr = await project(db, c, pid)
      check(
        !curr.github && curr.proof === p.proof && !(await db.get('binding', '', String(info.id))),
        'Vínculo já existente ou expirado.',
        409,
      )
      curr.github = { repo, install: inst.id, repoId: info.id }
      curr.base = info.default_branch
      await db.put('binding', '', String(info.id), { w: curr.w, p: curr.id })
      await db.put('project', curr.w, curr.id, curr)
      await log(db, curr.w, c.actor, 'Vinculou repositório', repo)
      return cleanProject(curr)
    })
  }
  async function disconnect(db, p, actor) {
    if (p.github) await db.remove('binding', '', String(p.github.repoId))
    delete p.github
    p.proof = token()
    await db.put('project', p.w, p.id, p)
    for (const q of await db.list('queue', p.id)) {
      const j = await db.get('job', p.id, q.id)
      if (j?.checks) {
        j.checks = null
        await outcome(db, j, 'canceled', 'Repositório desconectado.')
      }
    }
    await log(db, p.w, actor, 'Desconectou GitHub', p.name)
    return { ok: true }
  }
  async function hook(raw, headers) {
    ready()
    const expected = 'sha256=' + createHmac('sha256', env.GITHUB_WEBHOOK_SECRET).update(raw).digest('hex')
    check(equal(headers['x-hub-signature-256'], expected), 'Assinatura inválida.', 401)
    const type = headers['x-github-event']
    if (!['pull_request', 'installation', 'installation_repositories'].includes(type))
      return { ignored: true }
    const e = JSON.parse(raw)
    if (
      (type === 'installation' && e.action === 'deleted') ||
      (type === 'installation_repositories' && e.action === 'removed')
    ) {
      return store.tx(async (db) => {
        for (const repo of e.repositories_removed || e.repositories || []) {
          const link = await db.get('binding', '', String(repo.id))
          if (!link) continue
          const p = await db.get('project', link.w, link.p)
          if (p?.github?.install === e.installation.id) await disconnect(db, p, 'GitHub')
        }
        return { ok: true }
      })
    }
    if (
      type !== 'pull_request' ||
      !['opened', 'reopened', 'synchronize', 'ready_for_review', 'labeled', 'unlabeled', 'closed'].includes(
        e.action,
      )
    )
      return { ignored: true }
    return store.tx(async (db) => {
      const event = hash(raw)
      if (await db.get('githubEvent', '', event)) return { duplicate: true }
      const link = await db.get('binding', '', String(e.repository.id))
      if (!link) return { ignored: true }
      const p = await db.get('project', link.w, link.p)
      if (
        !p?.github ||
        p.github.install !== e.installation?.id ||
        p.github.repo !== nameOf(e.repository.full_name) ||
        e.pull_request.base.ref !== p.base
      )
        return { ignored: true }
      await db.put('githubEvent', '', event, { at: now() })
      await db.clean('githubEvent', Date.now() - 86400000 * 30)
      if (e.pull_request.draft || e.pull_request.head.repo?.id !== p.github.repoId) return { ignored: true }
      const task = {
        id: event,
        type: 'pr',
        repoId: p.github.repoId,
        p: p.id,
        w: p.w,
        attempts: 0,
        pr: integer(e.number, 1),
        sha: ref(e.pull_request.head.sha),
        action: e.action,
      }
      await db.put('task', '', event, task)
      return { ok: true }
    })
  }
  async function processTask(task) {
    const p = await store.tx((db) => db.get('project', task.w, task.p))
    if (!p?.github || (task.repoId || task.checks?.repoId) !== p.github.repoId) return
    const gh = p.github,
      root = '/repos/' + gh.repo
    const access = await installation(gh.install, gh.repoId)
    if (task.type === 'publish') {
      const conclusion =
        task.status === 'passed'
          ? 'success'
          : task.status === 'failed'
            ? 'failure'
            : task.status === 'canceled'
              ? 'cancelled'
              : 'action_required'
      return api(root + '/check-runs/' + task.checks.checkId, access, 'PATCH', {
        status: 'completed',
        conclusion,
        output: {
          title: conclusion === 'success' ? 'Regras verificadas' : 'Confira o ensaio',
          summary: safe(task.note),
        },
      })
    }
    const pr = await api(root + '/pulls/' + task.pr, access)
    if (pr.head.sha !== task.sha || pr.head.repo?.id !== gh.repoId || pr.base.ref !== p.base || pr.draft)
      return
    if (task.action === 'closed' || pr.state !== 'open') {
      await store.tx(async (db) => {
        for (const q of await db.list('queue', p.id)) {
          const j = await db.get('job', p.id, q.id)
          if (j?.heads.some((h) => h.pr === task.pr))
            await outcome(db, j, 'canceled', 'Um dos PRs foi encerrado.')
        }
      })
      return
    }
    const files = []
    for (let page = 1; page <= 3; page++) {
      const batch = await api(root + '/pulls/' + task.pr + '/files?per_page=100&page=' + page, access)
      files.push(...batch)
      if (batch.length < 100) break
    }
    const analysis = audit(files, { unlisted: Math.max(0, (pr.changed_files || 0) - files.length) })
    const heads = [summarize(pr)]
    if (p.parallel) {
      const open = await api(
        root + '/pulls?state=open&per_page=100&base=' + encodeURIComponent(p.base),
        access,
      )
      for (const x of open)
        if (
          heads.length < 5 &&
          !x.draft &&
          x.head.repo?.id === gh.repoId &&
          x.base.sha === pr.base.sha &&
          x.head.sha !== pr.base.sha &&
          !heads.some((h) => h.sha === x.head.sha)
        )
          heads.push(summarize(x))
    }
    if (await store.tx((db) => db.get('review', p.id, task.id))) return
    const hasRules = await store.tx(async (db) => (await approved(db, p)).length > 0)
    const blocking = p.blockAudit && auditBlocks(analysis)
    const run = hasRules && p.workerHash
    const summary =
      analysis.high +
      ' alerta(s) forte(s), ' +
      analysis.review +
      ' para revisão. ' +
      analysis.omitted +
      ' arquivo(s) sem diff, ' +
      analysis.blockingOmitted +
      ' pendente(s) de análise. ' +
      (run
        ? 'Aguardando o executor confiável.'
        : p.requireRuns
          ? 'Configure executor e regras aprovadas.'
          : 'Somente auditoria estática habilitada.')
    const state = run
      ? { status: 'in_progress' }
      : {
          status: 'completed',
          conclusion: blocking ? 'failure' : p.requireRuns ? 'action_required' : 'neutral',
        }
    const output = {
      title: 'Auditoria de testes',
      summary:
        summary +
        '\n' +
        analysis.findings
          .slice(0, 8)
          .map(
            (x) =>
              (x.level === 'high' ? 'Forte' : 'Revisar') + ' · ' + safe(x.file) + ' · ' + safe(x.message),
          )
          .join('\n'),
    }
    const checkRun = await api(root + '/check-runs', access, 'POST', {
      name: 'Contraprova',
      head_sha: task.sha,
      external_id: task.id,
      ...state,
      output,
    })
    const review = {
      id: task.id,
      at: now(),
      pr: task.pr,
      sha: task.sha,
      title: ('#' + task.pr + ' ' + pr.title).slice(0, 160),
      ...analysis,
      checkId: checkRun.id,
      heads,
      summary,
    }
    try {
      await store.tx(async (db) => {
        const current = await db.get('project', p.w, p.id)
        check(current?.github?.repoId === gh.repoId, 'Vínculo expirado.', 409)
        await charge(db, await db.get('space', '', p.w))
        for (const q of await db.list('queue', p.id)) {
          const j = await db.get('job', p.id, q.id)
          if (j?.heads.some((h) => h.pr === task.pr && (h.sha !== task.sha || j.heads[0].pr === task.pr)))
            await outcome(db, j, 'canceled', 'Nova análise solicitada.')
        }
        if (run)
          await enqueue(db, p, 'GitHub', {
            base: pr.base.sha,
            heads,
            checks: { repoId: gh.repoId, checkId: checkRun.id, blocking },
          })
        await db.put('review', p.id, review.id, review)
        await log(db, p.w, 'GitHub', 'Auditou PR', review.title)
      })
    } catch (e) {
      await api(root + '/check-runs/' + checkRun.id, access, 'PATCH', {
        status: 'completed',
        conclusion: 'action_required',
        output: {
          title: 'Análise suspensa',
          summary: e.status === 429 ? 'Limite mensal atingido.' : 'Confira as configurações no painel.',
        },
      })
      if (e.status === 429) return
      throw e
    }
    if (p.autoAI) {
      const prompt = {
        title: review.title,
        diffs: files.slice(0, 12).map((f) => ({ file: f.filename, patch: f.patch?.slice(0, 1500) })),
      }
      try {
        await propose(store, env, p, 'GitHub', prompt, fetcher, 'PR #' + task.pr)
      } catch (e) {
        await store.tx((db) =>
          log(db, p.w, 'GitHub', 'Falha ao gerar cenário de IA', String(e.status || 500)),
        )
      }
    }
  }
  async function tick() {
    const task = await store.tx(async (db) => {
      const t = (await db.list('task', '', 500)).reverse().find((x) => !x.until || x.until < Date.now())
      if (t) {
        t.until = Date.now() + 240000
        t.attempts++
        await db.put('task', '', t.id, t)
      }
      return t
    })
    if (!task) return false
    try {
      await processTask(task)
      await store.tx((db) => db.remove('task', '', task.id))
    } catch (e) {
      await store.tx(async (db) => {
        if (task.attempts < 3) {
          task.until = Date.now() + task.attempts * 30000
          await db.put('task', '', task.id, task)
        } else {
          await db.remove('task', '', task.id)
          await log(
            db,
            task.w,
            'GitHub',
            'Falha após 3 tentativas',
            e instanceof Problem ? e.message : 'Verifique a instalação.',
          )
        }
      })
    }
    return true
  }
  return { hook, connect, tick, disconnect }
}
