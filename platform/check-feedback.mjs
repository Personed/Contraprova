import { hash, integer, requireThat as check } from './common.mjs'

export const canComment = (inst) =>
  inst.permissions?.pull_requests === 'write' || inst.permissions?.issues === 'write'

export const repeatAction = {
  label: 'Repetir análise',
  description: 'Reavaliar a revisão atual',
  identifier: 'counter-rerun',
}

export function annotationsFor(analysis, files) {
  const present = new Set(files.filter((f) => f.status !== 'removed').map((f) => f.filename))
  return analysis.findings
    .filter(
      ({ file, line }) =>
        present.has(file) && Number.isSafeInteger(line) && line > 0 && !/[\u0000-\u001f]/.test(file),
    )
    .slice(0, 50)
    .map(({ file, line, level, message }) => ({
      path: file,
      start_line: line,
      end_line: line,
      annotation_level: level === 'high' ? 'failure' : 'warning',
      message,
    }))
}

export const validReviewer = (sender) =>
  sender?.type === 'User' &&
  Number.isSafeInteger(sender.id) &&
  typeof sender.login === 'string' &&
  /^[a-z0-9-]{1,39}$/i.test(sender.login)

export async function mayRepeat(get, sender) {
  if (!validReviewer(sender)) return false
  const result = await get('/collaborators/' + encodeURIComponent(sender.login) + '/permission', {
    allowMissing: true,
  })
  return (
    result?.user?.id === sender.id &&
    result.user.login?.toLowerCase() === sender.login.toLowerCase() &&
    ['admin', 'maintain', 'write'].includes(result.permission)
  )
}

// Uma falha na Issues API nunca repete a medição, a cobrança ou a criação do Check.
export async function queueComment(db, p, batch, state) {
  if (!batch?.commentPr) return
  const { repoId, install } = p.github
  const slot = hash(JSON.stringify([p.id, repoId, install, batch.commentPr, Boolean(batch.group)]))
  const id = 'feedback:' + slot
  const old = await db.get('checkFeedback', p.id, slot)
  if (old?.generation > batch.generation) return
  const record = {
    generation: batch.generation,
    checkId: batch.checkId,
    sha: batch.heads[0].sha,
    pr: batch.commentPr,
    group: Boolean(batch.group),
    state,
    ...(old?.commentId && { commentId: old.commentId }),
  }
  await db.put('checkFeedback', p.id, slot, record)
  // Um único publicador por comentário. Uma alteração durante o envio será
  // observada no fim da transação e publicada na próxima passagem.
  if (!(await db.get('task', '', id)))
    await db.put('task', '', id, { id, slot, type: 'comment', p: p.id, w: p.w, repoId, install, attempts: 0 })
}

const results = {
  in_progress: 'Em análise',
  success: 'Aprovado',
  failure: 'Divergiu',
  neutral: 'Somente auditoria',
  cancelled: 'Cancelado',
  action_required: 'Requer revisão',
  stale: 'Revisão desatualizada',
}

export async function postComment(task, p, inst, store, get, send) {
  if (!canComment(inst)) return
  const current = await store.tx((db) => db.get('checkFeedback', p.id, task.slot))
  if (!current) return
  const marker = '<!-- counter:' + task.slot + ' -->'
  const url = 'https://github.com/' + p.github.repo + '/runs/' + current.checkId
  const body =
    marker +
    '\n**Counter · ' +
    (current.group ? 'Fila de merge' : 'PR') +
    ' · ' +
    results[current.state] +
    '**\n\nRevisão \x60' +
    current.sha.slice(0, 12) +
    '\x60 · [Ver Check e evidências](' +
    url +
    ')'
  const path = '/issues/' + integer(current.pr, 1) + '/comments'
  const edit = (id) => send('/issues/comments/' + integer(id, 1), 'PATCH', { body })
  let id = current.commentId
  // Um 404 pode indicar remoção. Procurar o marcador antes de recriar a mensagem.
  if (id && (await edit(id)) === undefined) id = undefined
  if (!id) {
    // Recuperar um POST cuja resposta se perdeu sem editar comentários de terceiros.
    for (let page = 1; page <= 3; page++) {
      const list = await get(path + '?per_page=100&page=' + page)
      check(Array.isArray(list), 'Lista de comentários indisponível.', 502)
      const own = list.find(
        (c) =>
          c.body?.startsWith(marker) &&
          ((inst.app_id && c.performed_via_github_app?.id === inst.app_id) ||
            (inst.app_slug && c.user?.type === 'Bot' && c.user.login === inst.app_slug + '[bot]')),
      )
      if (own) {
        id = integer(own.id, 1)
        break
      }
      if (list.length < 100) break
      check(page < 3, 'Lista de comentários parcial.', 502)
    }
    if (id) check((await edit(id)) !== undefined, 'O comentário mudou durante a atualização.', 502)
    else id = integer((await send(path, 'POST', { body })).id, 1)
  }
  await store.tx(async (db) => {
    if ((await db.get('task', '', task.id))?.claim !== task.claim) return
    const latest = await db.get('checkFeedback', p.id, task.slot)
    if (!latest) return
    latest.commentId = id
    await db.put('checkFeedback', p.id, task.slot, latest)
    if (latest.generation !== current.generation || latest.state !== current.state)
      await db.put('task', '', task.id, { ...task, attempts: 0, claim: null })
    else await db.remove('task', '', task.id)
  })
}
