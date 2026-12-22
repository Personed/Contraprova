import { publishVerification } from './verification-check.mjs'
import { revokeVerifier, verification } from './verification.mjs'
import { repairPublisher } from './repair-github.mjs'
import { stopRepairs } from './repairs.mjs'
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
import {
  batchOf,
  saveBatch,
  refreshBatch,
  retireCheck,
  invalidateVerification,
  currentJob,
  policyOf,
  same,
} from './checks.mjs'
import { scopeDescription } from './check-results.mjs'
import { groupOf, queueSlot, queuePrefix, queueSnapshot, queueEnabled } from './merge-queue.mjs'
import {
  annotationsFor,
  repeatAction,
  canComment,
  validReviewer,
  mayRepeat,
  queueComment,
  postComment,
} from './check-feedback.mjs'
import { selectGroup } from './selection.mjs'
import { approved, propose } from './projects.mjs'
import { audit, auditBlocks } from '../lib/audit.mjs'
import { planCoverage } from '../lib/coverage.mjs'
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
const checkName = 'Counter'
export function github(env, store, fetcher = fetch) {
  const ready = () =>
    check(
      env.GITHUB_APP_ID && env.GITHUB_PRIVATE_KEY && env.GITHUB_WEBHOOK_SECRET,
      'Configure as credenciais do GitHub App.',
      409,
    )
  const request = (path, key, method = 'GET', data) =>
    remote(fetcher, 'https://api.github.com' + path, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: 'Bearer ' + key,
        'X-GitHub-Api-Version': '2022-11-28',
        'user-agent': 'Counter',
        'content-type': 'application/json',
      },
      body: data ? JSON.stringify(data) : undefined,
    })
  const decode = (res) => {
    check(
      res.ok,
      'GitHub respondeu ' + res.status + '. Confira instalação, permissões e vínculo na branch padrão.',
      502,
    )
    return res.status === 204 ? {} : res.json()
  }
  const api = (...args) => request(...args).then(decode)
  const installation = async (install, repoId, permissions = { contents: 'read', pull_requests: 'read' }) =>
    (
      await api('/app/installations/' + integer(install, 1) + '/access_tokens', appJwt(env), 'POST', {
        ...(repoId && { repository_ids: [repoId] }),
        permissions,
      })
    ).token
  function checkInstallation(inst) {
    check(!inst.suspended_at, 'Reative a instalação suspensa do GitHub App.', 409)
    const missing = ['contents', 'metadata', 'pull_requests', 'checks'].filter(
      (name) => !(name === 'checks' ? ['write'] : ['read', 'write']).includes(inst.permissions?.[name]),
    )
    check(
      !missing.length,
      'Confira permissões do GitHub App (' +
        missing.join(', ') +
        '). Checks exige escrita e as demais exigem leitura.',
      409,
    )
    check(
      Array.isArray(inst.events) && ['pull_request', 'push'].every((event) => inst.events.includes(event)),
      'Assine os eventos Pull request e Push no GitHub App.',
      409,
    )
  }
  async function checkBase(repo, base, access) {
    const branch = await api(
      '/repos/' + repo + '/git/ref/heads/' + base.split('/').map(encodeURIComponent).join('/'),
      access,
    )
    check(
      branch.ref === 'refs/heads/' + base && branch.object?.type === 'commit',
      'Confira a branch de referência no GitHub.',
      409,
    )
    return ref(branch.object.sha)
  }
  const { publishRepair, cleanupRepair } = repairPublisher(store, async ({ repo, repoId, install, base }) => {
    ready()
    const root = '/repos/' + nameOf(repo)
    const inst = await api(root + '/installation', appJwt(env))
    check(
      inst.id === install && (!inst.app_id || String(inst.app_id) === String(env.GITHUB_APP_ID)),
      'A instalação mudou.',
      409,
    )
    checkInstallation(inst)
    check(
      inst.permissions.contents === 'write' && inst.permissions.pull_requests === 'write',
      'Autorize escrita em Contents e Pull requests para propostas.',
      409,
    )
    const access = await installation(install, repoId, { contents: 'write', pull_requests: 'write' })
    const info = await api(root, access)
    check(
      info.id === repoId && nameOf(info.full_name) === repo && info.default_branch,
      'O vínculo do repositório mudou.',
      409,
    )
    return {
      defaultBranch: info.default_branch,
      base: () => checkBase(repo, base, access),
      async call(path, method, body, missing) {
        const response = await request(root + path, access, method, body)
        if (missing && response.status === 404) return
        return decode(response)
      },
    }
  })

  async function diagnose(p) {
    ready()
    check(p.github, 'Vincule o repositório antes de validar o GitHub App.', 409)
    const { repo, install, repoId } = p.github
    const inst = await api('/repos/' + nameOf(repo) + '/installation', appJwt(env))
    check(inst.id === install, 'A instalação mudou. Confira o vínculo do GitHub App.', 409)
    checkInstallation(inst)
    const access = await installation(install, repoId)
    const info = await api('/repos/' + repo, access)
    check(
      info.id === repoId && nameOf(info.full_name) === repo,
      'O repositório diverge do vínculo aprovado.',
      409,
    )
    const sha = await checkBase(repo, p.base, access)
    return {
      repo,
      base: p.base,
      sha,
      mergeQueue: queueEnabled(inst),
      comments: canComment(inst),
      repeat: inst.events.includes('check_run'),
    }
  }
  async function connect(auth, w, pid, b) {
    ready()
    const p = await store.tx(async (db) => {
      const c = await context(db, auth, w)
      may(c, 'owner')
      return project(db, c, pid)
    })
    const repo = nameOf(b.repo)
    const inst = await api('/repos/' + repo + '/installation', appJwt(env))
    checkInstallation(inst)
    const access = await installation(inst.id)
    const info = await api('/repos/' + repo, access)
    check(nameOf(info.full_name) === repo, 'Nome do repositório divergente.')
    const proofPath = (dir) =>
      '/repos/' + repo + '/contents/' + dir + '/connect.txt?ref=' + encodeURIComponent(info.default_branch)
    let response = await request(proofPath('.counter'), access)
    // Só um arquivo ausente permite consultar o caminho anterior. Um código inválido bloqueia o vínculo.
    if (response.status === 404) {
      await response.body?.cancel()
      response = await request(proofPath('.contraprova'), access)
    }
    const file = await decode(response)
    check(
      file.type === 'file' &&
        file.encoding === 'base64' &&
        Buffer.from(file.content, 'base64').toString().trim() === p.proof,
      'Código de vínculo ausente na branch padrão.',
      403,
    )
    await checkBase(repo, info.default_branch, access)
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
    await stopRepairs(db, p, actor)
    await revokeVerifier(db, p)
    if (p.github) await db.remove('binding', '', String(p.github.repoId))
    for await (const { value: batch } of db.scan('checkBatch', p.id)) {
      await db.remove('checkBatch', p.id, String(batch.pr))
      if (batch.pending) await db.remove('task', '', batch.pending)
      if (batch.jobId) await db.remove('task', '', batch.jobId)
    }
    for await (const { id } of db.scan('checkFeedback', p.id)) {
      await db.remove('task', '', 'feedback:' + id)
      await db.remove('checkFeedback', p.id, id)
    }
    delete p.github
    // Números de PR e justificativas pertencem ao vínculo anterior.
    delete p.selection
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
  async function scheduleReconciliation(db, p, batch, event) {
    const id = hash(JSON.stringify([p.id, batch.pr, batch.generation, event]))
    const pending = await db.get('task', '', id)
    if (pending) {
      // A leitura em voo pode preceder o novo aviso. Revogar a reserva faz
      // owned() descartar essa leitura, sem contar a interrupção como falha.
      if (batch.group && pending.claim)
        await db.put('task', '', id, { ...pending, claim: null, attempts: pending.attempts - 1 })
      return
    }
    await db.put('task', '', id, {
      id,
      type: 'reconcile',
      p: p.id,
      w: p.w,
      repoId: p.github.repoId,
      install: p.github.install,
      pr: batch.pr,
      generation: batch.generation,
      attempts: 0,
    })
  }
  async function hook(raw, headers) {
    ready()
    const expected = 'sha256=' + createHmac('sha256', env.GITHUB_WEBHOOK_SECRET).update(raw).digest('hex')
    check(equal(headers['x-hub-signature-256'], expected), 'Assinatura inválida.', 401)
    const type = headers['x-github-event']
    if (
      ![
        'pull_request',
        'push',
        'installation',
        'installation_repositories',
        'merge_group',
        'check_run',
        'delete',
      ].includes(type)
    )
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

    if (type === 'installation' || type === 'installation_repositories') return { ignored: true }
    if (type === 'merge_group' && !['checks_requested', 'destroyed'].includes(e.action))
      return { ignored: true }
    if (
      type === 'check_run' &&
      !(
        e.action === 'rerequested' ||
        (e.action === 'requested_action' && e.requested_action?.identifier === repeatAction.identifier)
      )
    )
      return { ignored: true }
    if (
      type === 'pull_request' &&
      ![
        'opened',
        'reopened',
        'synchronize',
        'ready_for_review',
        'converted_to_draft',
        'edited',
        'labeled',
        'unlabeled',
        'closed',
        'dequeued',
      ].includes(e.action)
    )
      return { ignored: true }
    return store.tx(async (db) => {
      const link = await db.get('binding', '', String(e.repository?.id))
      if (!link) return { ignored: true }
      const p = await db.get('project', link.w, link.p)
      if (
        !p?.github ||
        p.github.install !== e.installation?.id ||
        p.github.repo !== nameOf(e.repository.full_name) ||
        p.github.repoId !== e.repository.id
      )
        return { ignored: true }
      const push = type === 'push'
      const queueRef =
        type === 'delete' && e.ref_type === 'branch' ? 'refs/heads/' + e.ref : push ? e.ref : ''
      const temporary = queueRef?.startsWith(queuePrefix(p.base))
      if (
        queueRef?.startsWith('refs/heads/counter/fix-') ||
        e.pull_request?.head?.ref?.startsWith('counter/fix-')
      ) {
        const v = await verification(db, p)
        if (
          v &&
          ((queueRef === 'refs/heads/' + v.branch && (type === 'delete' || e.after !== v.commit)) ||
            (e.number === v.number &&
              ['synchronize', 'closed', 'edited', 'ready_for_review'].includes(e.action)))
        )
          await invalidateVerification(db, p)
      }
      if (type === 'delete' && !temporary) return { ignored: true }
      const pr = e.pull_request
      if (
        (push && !temporary && e.ref !== 'refs/heads/' + p.base) ||
        (type === 'pull_request' && pr?.base?.ref !== p.base && e.changes?.base?.ref?.from !== p.base)
      )
        return { ignored: true }
      // A mesma composição pode voltar à fila com outro delivery. Sem o
      // identificador, a geração ativa ainda elimina notificações repetidas.
      const lifecycle = type === 'merge_group' || type === 'check_run' || temporary || e.action === 'dequeued'
      const delivery = headers['x-github-delivery']
      const event = lifecycle && delivery ? hash(JSON.stringify([p.id, type, delivery])) : hash(raw)
      if (!lifecycle || delivery || type === 'check_run') {
        if (await db.get('githubEvent', '', event)) return { duplicate: true }
        await db.put('githubEvent', '', event, { at: now() })
        await db.clean('githubEvent', Date.now() - 86400000 * 30)
      }
      if (type === 'check_run') {
        const run = e.check_run
        if (
          !run?.id ||
          String(run.app?.id) !== String(env.GITHUB_APP_ID) ||
          run.name !== checkName ||
          !run.external_id ||
          !validReviewer(e.sender)
        )
          return { ignored: true }
        for await (const { value: batch } of db.scan('checkBatch', p.id)) {
          if (
            batch.checkId !== run.id ||
            batch.externalId !== run.external_id ||
            batch.heads[0].sha !== run.head_sha
          )
            continue
          if (batch.jobId) {
            const job = await db.get('job', p.id, batch.jobId)
            if (
              !job ||
              ['waiting', 'running'].includes(job.status) ||
              (await db.get('task', '', batch.jobId))
            )
              return { ignored: true }
          }
          // A autorização ainda será consultada. Um revisor não pode reservar
          // a repetição de outro enquanto aguarda a resposta do GitHub.
          const id =
            'repeat:' + hash(JSON.stringify([batch.externalId, e.sender.id, e.sender.login.toLowerCase()]))
          if (await db.get('task', '', id)) return { duplicate: true }
          await db.put('task', '', id, {
            id,
            type: 'repeat',
            p: p.id,
            w: p.w,
            repoId: p.github.repoId,
            install: p.github.install,
            pr: batch.pr,
            generation: batch.generation,
            checkId: run.id,
            attempts: 0,
            sender: { id: e.sender.id, login: e.sender.login, type: e.sender.type },
          })
          return { ok: true }
        }
        return { ignored: true }
      }
      if (type === 'merge_group') {
        const group = groupOf(e.merge_group, p.base)
        if (!group) return { ignored: true }
        const key = queueSlot(group)
        const old = await batchOf(db, p, key)
        const remove = e.action === 'destroyed'
        if (remove && !same(old?.group, group)) return { ignored: true }
        if (!remove && same(old?.group, group)) {
          // A mesma ponta pode voltar com outra entrada após uma saída perdida.
          if (old.heads) await scheduleReconciliation(db, p, old, 'queue')
          return { duplicate: true }
        }
        await refreshBatch(
          db,
          p,
          key,
          remove ? 'Grupo removido da fila.' : 'Nova composição da fila.',
          remove,
          group,
        )
        return { ok: true }
      }
      const targets = new Set()
      let reconciling = false
      let retired = false
      const eligible =
        type === 'pull_request' &&
        e.action !== 'dequeued' &&
        pr.base.ref === p.base &&
        pr.head.repo?.id === p.github.repoId &&
        !pr.draft &&
        e.action !== 'closed'
      if (eligible) targets.add(integer(e.number, 1))
      for await (const { value: batch } of db.scan('checkBatch', p.id)) {
        if (batch.group) {
          const group = batch.group
          if (temporary && group.ref !== queueRef) continue
          const member = batch.heads?.[0].members?.find((m) => m.pr === e.number)
          // Uma ponta intermediária pode ter se perdido ou a mesma referência
          // pode ter sido recriada com outros IDs de entrada e o mesmo SHA.
          const uncertain = temporary
            ? e.before !== group.sha
            : e.before && e.before !== group.base && e.after !== group.base
          if (push && batch.heads && uncertain) {
            await scheduleReconciliation(db, p, batch, 'queue')
            reconciling = true
            continue
          }
          if (
            temporary
              ? type === 'delete' || (e.before === group.sha && e.after !== group.sha)
              : push
                ? e.after !== group.base
                : member && (e.action === 'dequeued' || !eligible || member.sha !== pr.head.sha)
          ) {
            await refreshBatch(db, p, batch.pr, 'Grupo removido ou alterado.', true)
            retired = true
          }
          continue
        }
        if (temporary || e.action === 'dequeued') continue
        // Uma releitura antes da publicação pode já ter incorporado o push.
        if (push && e.after && e.after === batch.base) continue
        // Se nenhum dos dois extremos coincide, pode ser uma entrega atrasada
        // ou um avanço com eventos perdidos. Conferir antes de gastar outra cota.
        // Uma candidata que estava fora da matriz pode ganhar prioridade.
        // Conferir a lista antes de debitar uma nova análise dos outros alvos.
        const other = !push && batch.pr !== e.number && !batch.heads?.some((h) => h.pr === e.number)
        if (
          (push && batch.generation && batch.base && e.before && e.before !== batch.base) ||
          (other && p.parallel && batch.pool && (eligible || batch.excluded?.includes(e.number)))
        ) {
          await scheduleReconciliation(db, p, batch, event)
          reconciling = true
          continue
        }
        if (
          push ||
          batch.pr === e.number ||
          batch.heads?.some((h) => h.pr === e.number) ||
          (p.parallel && eligible)
        )
          targets.add(batch.pr)
      }
      for (const target of targets)
        await refreshBatch(
          db,
          p,
          target,
          push ? 'A referência da base mudou.' : 'A composição dos PRs mudou.',
        )
      return targets.size || reconciling || retired ? { ok: true } : { ignored: true }
    })
  }

  async function readFiles(get, number, pages) {
    const files = []
    for (let page = 1; page <= pages; page++) {
      const batch = await get('/pulls/' + number + '/files?per_page=100&page=' + page)
      check(Array.isArray(batch) && batch.length <= 100, 'Lista de arquivos inválida.', 502)
      files.push(...batch)
      if (batch.length < 100) break
    }
    return files
  }

  // Congelar os sinais usados na escolha. A própria medição pode mudar o histórico.
  // Revalidar a base, todo o universo de candidatos e os detalhes de cada participante.
  async function snapshot(p, target, get, previous) {
    const valid = (pr) => {
      check(
        pr &&
          Number.isSafeInteger(pr.number) &&
          ['open', 'closed'].includes(pr.state) &&
          typeof pr.draft === 'boolean' &&
          typeof pr.base?.ref === 'string' &&
          pr.head &&
          (pr.head.repo === null || Number.isSafeInteger(pr.head.repo?.id)),
        'Leitura incompleta do PR.',
        502,
      )
      return (
        pr.state === 'open' && !pr.draft && pr.base.ref === p.base && pr.head.repo?.id === p.github.repoId
      )
    }
    const pr = await get('/pulls/' + target)
    check(pr.number === target, 'PR divergente.', 502)
    if (!valid(pr)) return null
    const heads = [summarize(pr)]
    const base = ref(pr.base.sha)
    if (heads[0].sha === base) return null
    async function readPool(confirm = false) {
      const listed = new Map()
      const direct = new Map()
      let partial = false
      if (p.parallel) {
        const list = await get('/pulls?state=open&per_page=100&base=' + encodeURIComponent(p.base))
        check(
          Array.isArray(list) &&
            list.length <= 100 &&
            (list.length === 100 || list.some((x) => x.number === target)),
          'Lista incompleta de PRs.',
          502,
        )
        // Em páginas cheias o alvo pode não aparecer na lista das vizinhas.
        const page = new Set(list.map((x) => x.number))
        const self = list.find((x) => x.number === target) || (confirm ? await get('/pulls/' + target) : pr)
        check(
          page.size === list.length &&
            valid(self) &&
            self.base.sha === base &&
            same(summarize(self), heads[0]),
          'Leituras divergentes do PR alvo.',
          502,
        )
        partial = list.length === 100
        function include(x) {
          if (x.number === target || !valid(x)) return
          check(x.base.sha === base, 'Base divergente na lista de PRs.', 502)
          listed.set(integer(x.number, 1), x)
        }
        for (const x of list) include(x)
        // Uma página cheia não prova que a fixação está indisponível. Consulte
        // somente os números ausentes (até quatro) e aplique os mesmos filtros.
        if (partial && p.selection?.pinned?.length) {
          const missing = p.selection.pinned.filter((n) => n !== target && !page.has(n))
          const extra = await Promise.all(
            missing.map((n) => get('/pulls/' + integer(n, 1), { allowMissing: true })),
          )
          for (const [i, item] of extra.entries()) {
            const number = missing[i]
            // Mesmo uma ausência precisa de confirmação antes de consumir cota.
            direct.set(number, item)
            if (item === undefined) continue
            check(item?.number === number, 'PR fixado divergente.', 502)
            include(item)
          }
        }
      }
      const candidates = [...listed.values()]
        .map((x) => ({ pr: x.number, sha: ref(x.head.sha) }))
        .sort((a, b) => a.pr - b.pr)
      const pool = hash(JSON.stringify([base, heads[0].sha, candidates, partial]))
      return { listed, candidates, pool, partial, direct }
    }
    const initial = await readPool()
    const { listed, candidates, pool, partial } = initial
    let details = initial.direct
    const view = { pr, base, heads, partial, pool }
    if (previous && previous.pool !== pool) return view
    let selected
    if (previous) selected = previous.heads.slice(1).map((h) => h.pr)
    else {
      const files = await readFiles(get, target, 3)
      const plan = await selectGroup(store, p, base, heads[0], candidates, files, (number) =>
        readFiles(get, number, 1),
      )
      // O SHA pode mudar durante a coleta de arquivos. Reconfirme também
      // as fixações fora da página, mesmo quando elas ocupam todas as vagas.
      if (plan.selection.ranked || details.size) {
        const confirmed = await readPool(true)
        check(confirmed.pool === pool, 'PR alterado durante a seleção.', 502)
        details = confirmed.direct
      }
      selected = plan.selected
      Object.assign(view, { files, selection: plan.selection, excluded: plan.excluded })
    }
    for (const number of selected) {
      const item = details.get(number) ?? (await get('/pulls/' + number))
      check(
        valid(item) &&
          item.number === number &&
          item.base.sha === base &&
          same(summarize(item), summarize(listed.get(number))),
        'PR alterado durante a leitura.',
        502,
      )
      heads.push(summarize(item))
    }
    const branch = await get('/git/ref/heads/' + p.base.split('/').map(encodeURIComponent).join('/'))
    check(
      branch.ref === 'refs/heads/' + p.base &&
        branch.object?.type === 'commit' &&
        ref(branch.object.sha) === base,
      'Base divergente durante a consulta.',
      502,
    )
    return view
  }

  const sameBatch = (view, c) =>
    view &&
    view.base === c.base &&
    same(view.heads, c.heads) &&
    view.pool === c.pool &&
    view.partial === Boolean(c.partial)
  const rulesOf = async (db, p) => (await approved(db, p)).map((r) => r.id).sort()
  const owned = async (db, task) => (await db.get('task', '', task.id))?.claim === task.claim
  const suspended = {
    status: 'completed',
    conclusion: 'action_required',
    actions: [],
    output: {
      title: 'Revisão desatualizada',
      summary: 'A composição mudou ou não pôde ser confirmada. Exija nova análise.',
    },
  }

  async function publish(task, p, read, patch, actions) {
    const c = task.checks
    const locallyCurrent = () =>
      store.tx(async (db) => {
        if (!(await owned(db, task))) return false
        const curr = await db.get('project', p.w, p.id)
        const job = await db.get('job', p.id, task.id)
        return (
          (await currentJob(db, curr, job)) &&
          same(job.checks, c) &&
          job.status === task.status &&
          same(c.rules, await rulesOf(db, curr)) &&
          (job.status !== 'passed' ||
            (job.receipt && job.runs?.length === c.rules.length && c.rules.length > 0 && !c.blocking))
        )
      })
    const valid = async () => {
      const view = await read(c)
      return sameBatch(view, c) && (await locallyCurrent())
    }
    const invalidate = () =>
      store.tx(async (db) => {
        const curr = await db.get('project', p.w, p.id)
        if (curr?.github?.repoId !== c.repoId || curr.github.install !== c.install) return
        const batch = await batchOf(db, curr, c.pr)
        if (batch?.generation === c.generation && batch.jobId === task.id) {
          await refreshBatch(db, curr, c.pr, 'Revisão desatualizada ao publicar.', Boolean(c.group))
        } else {
          // Uma requisição antiga pode ter terminado DEPOIS de o outro publicador
          // retirar o seu Check. Compensar apenas o ID dessa geração.
          await retireCheck(db, curr, c.checkId)
        }
      })
    if (!c.generation) return patch(c.checkId, suspended)
    if (!(await locallyCurrent())) return
    if (!(await valid())) return invalidate()
    const conclusion =
      { passed: 'success', failed: 'failure', canceled: 'cancelled' }[task.status] || 'action_required'
    try {
      const started = performance.now()
      await patch(c.checkId, {
        status: 'completed',
        conclusion,
        actions,
        ...(task.runId &&
          env.APP_URL && {
            details_url: new URL('/#execucoes/' + p.id + '/' + task.runId, env.APP_URL).href,
          }),
        output: {
          title:
            conclusion === 'success'
              ? c.group
                ? 'Grupo da fila aprovado'
                : c.policy?.checkScope === 'individual'
                  ? 'PR individual aprovado'
                  : 'Regras verificadas'
              : 'Confira o ensaio',
          summary: safe(task.note),
        },
      })
      task.publishMs = Math.round(performance.now() - started)
      if (conclusion === 'success' && !(await valid())) return invalidate()
      await store.tx(async (db) => {
        const batch = await batchOf(db, p, c.pr)
        if (batch?.generation === c.generation && batch.checkId === c.checkId && (await owned(db, task)))
          await queueComment(db, p, batch, conclusion)
      })
    } catch (error) {
      // PATCH pode ter sido aplicado mesmo em caso de timeout. Nunca deixar um
      // sucesso sem confirmação aguardando uma retentativa da leitura.
      if (conclusion === 'success') {
        try {
          await patch(c.checkId, suspended)
        } catch {
          await store.tx((db) => retireCheck(db, p, c.checkId))
        }
      }
      throw error
    }
  }

  async function reconcile(db, p, task, view) {
    const batch = await batchOf(db, p, task.pr)
    if (batch?.generation !== task.generation) return
    if (sameBatch(view, batch)) return
    // null indica um alvo inelegível. Sem confirmação após as tentativas,
    // retirar o Check e solicitar nova análise.
    await refreshBatch(
      db,
      p,
      task.pr,
      'Base ou participantes sem confirmação.',
      view === null || Boolean(batch.group && !view),
    )
  }

  async function processTask(task) {
    const p = await store.tx((db) => db.get('project', task.w, task.p))
    if (
      !p?.github ||
      (task.repoId || task.checks?.repoId) !== p.github.repoId ||
      (task.install && task.install !== p.github.install) ||
      (task.checks?.install && task.checks.install !== p.github.install)
    )
      return
    const gh = p.github,
      root = '/repos/' + gh.repo
    const inst = await api(root + '/installation', appJwt(env))
    check(
      inst.id === gh.install && (!inst.app_id || String(inst.app_id) === String(env.GITHUB_APP_ID)),
      'A instalação mudou.',
      409,
    )
    if (task.type === 'retire')
      check(
        !inst.suspended_at && inst.permissions?.checks === 'write',
        'A instalação não pode suspender o Check.',
        409,
      )
    else checkInstallation(inst)
    const access = await installation(
      gh.install,
      gh.repoId,
      task.type === 'retire'
        ? { checks: 'write' }
        : {
            contents: 'read',
            checks: 'write',
            pull_requests:
              task.type === 'comment' && inst.permissions?.pull_requests === 'write' ? 'write' : 'read',
            ...(task.type === 'comment' && inst.permissions?.issues === 'write' && { issues: 'write' }),
          },
    )
    const get = async (path, { allowMissing = false } = {}) => {
      const response = await request(root + path, access)
      if (allowMissing && response.status === 404) return undefined
      return decode(response)
    }
    const patch = (id, body) => api(root + '/check-runs/' + integer(id, 1), access, 'PATCH', body)
    if (task.type === 'retire') return patch(task.checkId, suspended)
    if (task.type === 'verification')
      return publishVerification({
        store,
        task,
        p,
        get,
        patch,
        owned,
        appId: env.GITHUB_APP_ID,
        post: (body) => api(root + '/check-runs', access, 'POST', body),
      })
    if (task.type === 'comment')
      return postComment(task, p, inst, store, get, async (path, method, body) => {
        const response = await request(root + path, access, method, body)
        if (method === 'PATCH' && response.status === 404) return undefined
        return decode(response)
      })
    const read = async (batch) => {
      if (!batch.group) return snapshot(p, batch.pr, get, batch.heads ? batch : undefined)
      check(queueEnabled(inst), 'Confira a leitura de Merge queues e o evento merge_group.', 409)
      return queueSnapshot(
        p,
        batch.group,
        get,
        (body) => api('/graphql', access, 'POST', body),
        batch.heads ? batch : undefined,
      )
    }
    const actions = inst.events.includes('check_run') ? [repeatAction] : []
    if (task.type === 'publish') return publish(task, p, read, patch, actions)
    if (task.type === 'repeat') {
      if (!actions.length) return
      const batch = await store.tx((db) => batchOf(db, p, task.pr))
      if (batch?.generation !== task.generation || batch.checkId !== task.checkId) return
      if (!(await mayRepeat(get, task.sender))) return
      const view = await read(batch)
      return store.tx(async (db) => {
        const current = await db.get('project', p.w, p.id)
        if (
          current?.github?.install !== gh.install ||
          current.github.repoId !== gh.repoId ||
          !(await owned(db, task))
        )
          return
        const latest = await batchOf(db, current, task.pr)
        if (latest?.generation !== task.generation || latest.checkId !== task.checkId) return
        if (!sameBatch(view, latest))
          return refreshBatch(
            db,
            current,
            task.pr,
            'Composição alterada antes da repetição.',
            Boolean(latest.group) || !view,
          )
        await refreshBatch(db, current, task.pr, 'Nova análise autorizada pelo GitHub.')
        await log(db, p.w, 'GitHub', 'Solicitou repetição do Check', String(task.checkId))
      })
    }
    if (task.type === 'reconcile') {
      const batch = await store.tx((db) => batchOf(db, p, task.pr))
      if (batch?.generation !== task.generation) return
      const view = await read(batch)
      return store.tx(async (db) => {
        if (await owned(db, task)) await reconcile(db, p, task, view)
      })
    }
    const pending = async (db) =>
      (await owned(db, task)) && (await batchOf(db, p, task.pr))?.pending === task.id
    if (!task.generation) {
      return store.tx(async (db) => {
        if (!(await batchOf(db, p, task.pr)))
          await refreshBatch(db, p, task.pr, 'Atualização do formato de Check.')
      })
    }
    if (!(await store.tx(pending))) return
    const view = await read(task)
    if (!view)
      return store.tx(async (db) => {
        if (await pending(db)) await refreshBatch(db, p, task.pr, 'PR fora da base ou encerrado.', true)
      })
    const { pr, base, heads, excluded, partial, pool, selection, files } = view
    const unlisted = task.group ? view.unlisted : Math.max(0, integer(pr.changed_files, 0) - files.length)
    const sha = heads[0].sha
    const analysis = audit(files, { unlisted })
    if (selection?.ranked && unlisted) selection.targetPartial = true
    const rules = await store.tx((db) => rulesOf(db, p))
    const hasRules = rules.length > 0
    const blocking = p.blockAudit && auditBlocks(analysis)
    const run = hasRules && p.workerHash
    const requireRuns = Boolean(task.group) || p.requireRuns
    const signals = heads.slice(1).map((h) => selection.candidates.find((c) => c.pr === h.pr))
    const coverage =
      run && planCoverage(heads.length, task.group ? undefined : p.coverage, rules.length, signals)
    const auditSummary =
      analysis.high +
      ' alerta(s) forte(s), ' +
      analysis.review +
      ' para revisão. ' +
      analysis.omitted +
      ' arquivo(s) sem diff, ' +
      analysis.blockingOmitted +
      ' pendente(s) de análise. '
    const scope = {
      pr: task.pr,
      ...(task.group && { group: task.group }),
      ref: p.base,
      base,
      heads,
      excluded,
      partial,
      pool,
      selection,
      ...(coverage && { coverage }),
      policy: policyOf(p),
      audit: auditSummary,
    }
    const summary =
      auditSummary +
      (run
        ? 'Aguardando o executor confiável.'
        : requireRuns
          ? 'Configure executor e regras aprovadas.'
          : 'Somente auditoria estática habilitada.')
    const state = run
      ? { status: 'in_progress' }
      : {
          status: 'completed',
          conclusion: blocking ? 'failure' : requireRuns ? 'action_required' : 'neutral',
        }
    const output = {
      title: 'Auditoria de testes',
      annotations: annotationsFor(analysis, files),
      summary:
        summary +
        '\n' +
        safe(scopeDescription({ ...scope, audit: null })) +
        '\n' +
        analysis.findings
          .slice(0, 8)
          .map(
            (x) =>
              (x.level === 'high' ? 'Forte' : 'Revisar') + ' · ' + safe(x.file) + ' · ' + safe(x.message),
          )
          .join('\n'),
    }

    if (!(await store.tx(pending))) return
    // Um POST pode ter chegado ao GitHub antes da queda da conexão. Recuperar
    // pelo identificador da geração antes de abrir outro Check ou debitar cota.
    let checkRun
    if (task.attempts > 1) {
      for (const name of [checkName, 'Contraprova']) {
        const previous = await get(
          '/commits/' + sha + '/check-runs?check_name=' + name + '&filter=all&per_page=100',
        )
        check(Array.isArray(previous.check_runs), 'Checks indisponíveis.', 502)
        checkRun = previous.check_runs.find(
          (c) =>
            c.external_id === task.id &&
            c.head_sha === sha &&
            String(c.app?.id) === String(env.GITHUB_APP_ID),
        )
        if (checkRun) break
        check(previous.total_count === previous.check_runs.length, 'Leitura parcial de Checks.', 502)
      }
    }
    if (!checkRun)
      checkRun = await api(root + '/check-runs', access, 'POST', {
        name: checkName,
        head_sha: sha,
        external_id: task.id,
        ...(!run && { actions }),
        ...state,
        output,
      })
    const checkId = integer(checkRun.id, 1)
    const checks = {
      repoId: gh.repoId,
      repo: gh.repo,
      install: gh.install,
      ...scope,
      rules,
      generation: task.generation,
      checkId,
      blocking,
    }
    const review = {
      id: task.id,
      at: now(),
      ...(task.group ? { group: task.group } : { pr: task.pr }),
      sha,
      title: task.group
        ? 'Fila de merge · ' + sha.slice(0, 12)
        : ('#' + task.pr + ' ' + pr.title).slice(0, 160),
      ...analysis,
      checkId,
      heads,
      selection,
      ...(!task.group && p.parallel && p.selection?.reason && { selectionReason: p.selection.reason }),
      scopeDescription: scopeDescription(scope),
      summary,
    }
    try {
      const created = await store.tx(async (db) => {
        const current = await db.get('project', p.w, p.id)
        if (
          !(await pending(db)) ||
          current?.github?.repoId !== gh.repoId ||
          !same(policyOf(current), checks.policy) ||
          !same(rules, await rulesOf(db, current))
        ) {
          if (current?.github?.repoId === gh.repoId) await retireCheck(db, p, checkId)
          return false
        }
        if (!run) await charge(db, await db.get('space', '', p.w))
        const job = run ? await enqueue(db, p, 'GitHub', { base, heads, checks }) : null
        const batch = {
          pr: task.pr,
          ...(task.group && { group: task.group }),
          ...(canComment(inst) && { commentPr: view.target ?? task.pr }),
          externalId: task.id,
          generation: task.generation,
          heads,
          base,
          excluded,
          partial,
          pool,
          checkId,
          jobId: job?.id,
        }
        await saveBatch(db, p, batch)
        await queueComment(db, p, batch, state.conclusion ?? 'in_progress')
        await db.put('review', p.id, review.id, review)
        await log(db, p.w, 'GitHub', task.group ? 'Auditou fila de merge' : 'Auditou PR', review.title)
        return true
      })
      if (!created) return
    } catch (error) {
      await patch(checkId, {
        ...suspended,
        output: {
          title: 'Análise suspensa',
          summary: error.status === 429 ? 'Limite mensal atingido.' : 'Confira as configurações no painel.',
        },
      })
      if (error.status === 429) {
        if (task.group)
          await store.tx(async (db) => {
            if (await pending(db)) await refreshBatch(db, p, task.pr, 'Limite mensal atingido.', true)
          })
        return
      }
      throw error
    }
    if (p.autoAI && !task.group) {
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

  async function tick(at = Date.now()) {
    const task = await store.tx(async (db) => {
      const next = await db.dueTask(at)
      if (!next) return null
      next.claim = token()
      next.attempts++
      await db.put('task', '', next.id, next, at + 240000)
      return next
    })
    if (!task) return false
    try {
      if (task.type === 'repairCleanup') await cleanupRepair(task)
      else await processTask(task)
      await store.tx(async (db) => {
        if (!(await owned(db, task))) return
        if (task.type === 'publish' && Number.isInteger(task.publishMs)) {
          const job = await db.get('job', task.p, task.id)
          if (job?.timing) {
            job.timing.publishMs = task.publishMs
            await db.put('job', task.p, task.id, job, Date.parse(job.finished))
          }
        }
        await db.remove('task', '', task.id)
      })
    } catch (e) {
      await store.tx(async (db) => {
        if (!(await owned(db, task))) return
        if (task.attempts < 3) {
          await db.put('task', '', task.id, { ...task, claim: null }, at + task.attempts * 30000)
          return
        }
        await db.remove('task', '', task.id)
        const p = await db.get('project', task.w, task.p)
        if (task.type === 'verification' && p && 'verify:' + (await verification(db, p))?.id === task.id)
          await invalidateVerification(db, p)
        if (
          task.type === 'pr' &&
          task.group &&
          p?.github?.repoId === task.repoId &&
          p.github.install === task.install &&
          (await batchOf(db, p, task.pr))?.pending === task.id
        )
          await refreshBatch(db, p, task.pr, 'Grupo sem confirmação após três tentativas.', true)
        if (
          task.type === 'reconcile' &&
          p?.github?.repoId === task.repoId &&
          p.github.install === task.install
        )
          await reconcile(db, p, task)
        if (
          task.type === 'publish' &&
          p?.github?.repoId === task.checks.repoId &&
          p.github.install === task.checks.install
        ) {
          const c = task.checks
          const batch = await batchOf(db, p, c.pr)
          if (c.group && batch?.generation === c.generation && batch.checkId === c.checkId)
            await refreshBatch(db, p, c.pr, 'Publicação do grupo sem confirmação.', true)
          else await retireCheck(db, p, c.checkId)
        }
        await log(
          db,
          task.w,
          'GitHub',
          'Falha após 3 tentativas',
          e instanceof Problem ? e.message : 'Verifique a instalação.',
        )
      })
    }
    return true
  }
  return { hook, connect, diagnose, tick, disconnect, publishRepair }
}
