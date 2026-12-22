import { currentPlan, verification, saveVerification } from './verification.mjs'
import { retireCheck } from './checks.mjs'
import { integer, log, now, requireThat as check } from './common.mjs'

const name = 'Counter / Verificação independente'

// O rascunho aponta para a branch participante. Conferir também os outros PRs,
// a base protegida e a árvore criada pelo publicador da proposta.
async function confirmed({ plan, policy, q }, get) {
  const read = (path) => get(path, { allowMissing: true })
  const matches = async (branch, sha) => {
    const ref = await read('/git/ref/heads/' + branch.split('/').map(encodeURIComponent).join('/'))
    return ref?.ref === 'refs/heads/' + branch && ref.object?.type === 'commit' && ref.object.sha === sha
  }
  if (!(await matches(policy.base, plan.base))) return false
  for (const head of plan.heads) {
    const pr = await read('/pulls/' + head.pr)
    if (
      pr?.number !== head.pr ||
      pr.state !== 'open' ||
      pr.draft !== false ||
      pr.head?.repo?.id !== policy.repoId ||
      pr.head.sha !== head.sha ||
      pr.user?.login !== head.author ||
      pr.base?.repo?.id !== policy.repoId ||
      pr.base.ref !== policy.base ||
      pr.base.sha !== plan.base ||
      (head.pr === q.pr && pr.head.ref !== q.target)
    )
      return false
  }
  const candidate = await read('/git/commits/' + plan.commit)
  if (
    candidate?.sha !== plan.commit ||
    candidate.tree?.sha !== plan.tree ||
    candidate.parents?.length !== 1 ||
    candidate.parents[0].sha !== q.head
  )
    return false
  const draft = await read('/pulls/' + q.number)
  if (
    draft?.number !== q.number ||
    draft.state !== 'open' ||
    !draft.draft ||
    draft.changed_files !== 1 ||
    draft.head?.repo?.id !== policy.repoId ||
    draft.head.ref !== q.branch ||
    draft.head.sha !== plan.commit ||
    draft.base?.repo?.id !== policy.repoId ||
    draft.base.ref !== q.target ||
    draft.base.sha !== q.head
  )
    return false
  const diff = await read('/pulls/' + q.number + '/files?per_page=2')
  return (
    Array.isArray(diff) &&
    diff.length === 1 &&
    diff[0]?.filename === plan.path &&
    diff[0].status === 'modified' &&
    !diff[0].previous_filename &&
    (await matches(q.branch, plan.commit))
  )
}

function result(row, decision, reason) {
  const [conclusion, title] = {
    passed: ['success', 'Correção verificada nesta revisão'],
    rejected: ['failure', 'Correção reprovada'],
    review: ['action_required', 'Revisão humana obrigatória'],
  }[decision]
  const summary = [
    'Commit ' + row.commit,
    'Base ' + row.base,
    'Plano ' + row.revision,
    'Árvore ' + row.tree,
    'Imagem ' + row.image,
    'Adaptador ' + row.adapter,
    'Mínimo ' +
      row.minimum +
      ' · ' +
      (row.measured ?? 0) +
      ' estados medidos · ' +
      row.ruleRevisions.length +
      ' regras',
    'Resultado ' + reason,
    ...(row.failures ?? []).map(
      (f) => 'Relatório ' + f.index + ' · combinações com falha ' + f.failed.join(', '),
    ),
  ].join('\n\n')
  return { status: 'completed', conclusion, output: { title, summary } }
}

export async function publishVerification({ store, task, p, get, post, patch, owned, appId }) {
  const live = async (db) => {
    if (!(await owned(db, task))) return
    const current = await db.tokenProject(task)
    const row = current && (await verification(db, current))
    if (row?.status !== 'publishing' || 'verify:' + row.id !== task.id) return
    const pin = await currentPlan(db, current, row)
    if (pin) return { row, pin }
  }
  const request = await store.tx(live)
  if (!request) return
  const { row, pin } = request
  let checkId = row.checkId
  if (!checkId && task.attempts > 1) {
    const list = await get(
      '/commits/' + row.commit + '/check-runs?filter=all&per_page=100&check_name=' + encodeURIComponent(name),
    )
    check(
      Array.isArray(list.check_runs) && list.total_count === list.check_runs.length,
      'Lista de Checks incompleta.',
      502,
    )
    checkId = list.check_runs.find(
      (c) => c.external_id === task.id && c.head_sha === row.commit && String(c.app?.id) === String(appId),
    )?.id
  }
  if (!checkId) {
    const created = await post({ name, external_id: task.id, head_sha: row.commit, status: 'in_progress' })
    checkId = created.id
  }
  integer(checkId, 1)
  const save = async (status, reason) =>
    store.tx(async (db) => {
      const latest = await live(db)
      if (!latest) return false
      const v = latest.row
      v.checkId = checkId
      if (status) {
        Object.assign(v, { status, reason, published: now() })
        const { receipt, ...proof } = v
        await db.put('verificationProof', p.w + '/' + p.id, v.id, proof)
        await log(
          db,
          p.w,
          'GitHub',
          'Verificação independente · ' + status,
          v.commit + '/' + v.revision + '/' + checkId,
        )
      }
      await saveVerification(db, p, v)
      return true
    })
  const manual = async () => {
    try {
      await patch(checkId, result(row, 'review', 'stale'))
    } catch {
      await store.tx((db) => retireCheck(db, p, checkId))
    }
    await save('review', 'stale')
  }
  if (!(await save())) return manual()
  // Um PATCH de sucesso pode ter chegado mesmo quando o transporte falha.
  // Só expor o veredito depois da releitura do GitHub e da confirmação local.
  try {
    if (!(await confirmed(pin, get)) || !(await store.tx(live))) return manual()
    await patch(checkId, result(row, row.decision, row.reason))
    if (row.decision === 'passed' && !(await confirmed(pin, get))) return manual()
    if (!(await save(row.decision, row.reason))) return manual()
  } catch {
    await manual()
  }
}
