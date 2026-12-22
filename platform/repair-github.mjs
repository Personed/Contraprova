import { touchesVerification } from '../lib/audit.mjs'
import { hash, id, log, requireThat as check } from './common.mjs'
import { expireRepairs, guardPublication, publicationFailed, sameBinding } from './repairs.mjs'

const stale = 'O repositório, a base ou o PR mudou. Revise novamente.'
const sha = (s) => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s)
const branchName = (s) =>
  typeof s === 'string' &&
  /^[\w][\w.-]*(?:\/[\w.-]+)*$/.test(s) &&
  !s.includes('..') &&
  !s.startsWith('counter/fix-')

// Ler exatamente o blob do participante escolhido. Não aceitar arquivo novo, link, executável ou submódulo.
async function replacement(call, { path, head }, { before, after }) {
  const parent = await call('/git/commits/' + head)
  check(parent.sha === head && sha(parent.tree?.sha), stale, 409)
  const tree = await call('/git/trees/' + parent.tree.sha + '?recursive=1')
  const entries = tree.tree?.filter((e) => e.path === path)
  const file = entries?.[0]
  check(
    tree.truncated === false &&
      entries?.length === 1 &&
      file.type === 'blob' &&
      file.mode === '100644' &&
      sha(file.sha) &&
      Number.isSafeInteger(file.size) &&
      file.size >= 0 &&
      file.size <= 131072,
    'Arquivo ausente, grande ou não regular.',
    409,
  )
  const blob = await call('/git/blobs/' + file.sha)
  check(
    blob.sha === file.sha && blob.encoding === 'base64' && typeof blob.content === 'string',
    'Blob inválido.',
    409,
  )
  const bytes = Buffer.from(blob.content, 'base64')
  const text = bytes.toString('utf8')
  const at = text.indexOf(before)
  check(
    bytes.length === file.size &&
      !text.includes('\0') &&
      Buffer.from(text).equals(bytes) &&
      at >= 0 &&
      at === text.lastIndexOf(before),
    'Trecho ausente, ambíguo ou arquivo inválido.',
    409,
  )
  // Inclua as linhas completas para que o recorte de um literal não oculte uma asserção.
  const left = text.slice(0, at)
  const right = text.slice(at + before.length)
  const start = left.slice(left.lastIndexOf('\n') + 1)
  const end = right.split('\n', 1)[0]
  check(
    ![before, after].some((part) => touchesVerification(start + part + end)),
    'Linha de verificação protegida.',
    409,
  )
  const content = left + after + right
  return { base_tree: parent.tree.sha, tree: [{ path, mode: '100644', type: 'blob', content }] }
}

function matches(pr, record) {
  return (
    pr?.draft === true &&
    pr.head?.repo?.id === record.repoId &&
    pr.head.ref === record.branch &&
    pr.head.sha === record.commit &&
    pr.base?.repo?.id === record.repoId &&
    pr.base.ref === record.target
  )
}

export function repairPublisher(store, connect) {
  async function publishRepair({ policy, patch }) {
    const q = policy.proposal
    const guard = (remote) => store.tx((db) => guardPublication(db, policy, remote))
    let record
    try {
      await guard()
      const { call, base, defaultBranch } = await connect(policy)
      async function target() {
        check((await base()) === q.baseSha, stale, 409)
        const pr = await call('/pulls/' + q.pr)
        check(
          pr.number === q.pr &&
            pr.state === 'open' &&
            pr.draft === false &&
            pr.base?.repo?.id === policy.repoId &&
            pr.base?.ref === policy.base &&
            pr.base.sha === q.baseSha &&
            pr.head?.repo?.id === policy.repoId &&
            pr.head.sha === q.head &&
            branchName(pr.head.ref) &&
            pr.head.ref !== policy.base &&
            pr.head.ref !== defaultBranch,
          stale,
          409,
        )
        return pr.head.ref
      }
      const original = await target()
      const change = await replacement(call, q, patch)
      await guard()
      const tree = await call('/git/trees', 'POST', change)
      check(sha(tree.sha) && tree.sha !== change.base_tree, stale, 409)
      await guard()
      const revision = await call('/git/commits', 'POST', {
        message: 'Counter · proposta ' + q.id,
        parents: [q.head],
        tree: tree.sha,
      })
      check(sha(revision.sha) && revision.sha !== q.head, stale, 409)
      const branch = 'counter/fix-' + id()
      const ref = 'refs/heads/' + branch
      check(branch !== defaultBranch && branch !== policy.base && (await target()) === original, stale, 409)
      const plan = {
        w: policy.w,
        p: policy.p,
        repo: policy.repo,
        repoId: policy.repoId,
        install: policy.install,
        base: policy.base,
        branch,
        commit: revision.sha,
        tree: tree.sha,
        contentHash: hash(change.tree[0].content),
        target: original,
      }
      await guard(plan)
      record = plan
      const created = await call('/git/refs', 'POST', { ref, sha: record.commit })
      check(
        created.ref === ref && created.object?.type === 'commit' && created.object.sha === record.commit,
        stale,
        409,
      )
      check((await target()) === original, stale, 409)
      const live = await call('/git/ref/heads/' + branch)
      check(
        live.ref === ref && live.object?.type === 'commit' && live.object.sha === record.commit,
        stale,
        409,
      )
      await guard({ ...record, opening: true })
      record.opening = true
      const pr = await call('/pulls', 'POST', {
        title: 'Counter · proposta de correção para o PR #' + q.pr,
        body: [
          'Proposta aprovada para revisão humana. A correção ainda precisa de verificação independente.',
          'Participante ' + q.head,
          'Revisão da regra ' + q.ruleRevision,
          'Proposta ' + q.digest,
          'Branch temporária até ' + policy.expiresAt,
        ].join('\n\n'),
        head: branch,
        base: original,
        draft: true,
        maintainer_can_modify: false,
      })
      check(
        Number.isSafeInteger(pr.number) &&
          pr.number > 0 &&
          pr.state === 'open' &&
          matches(pr, record) &&
          pr.base.sha === q.head,
        stale,
        409,
      )
      record.number = pr.number
      await guard(record)
      return { status: 'draft', number: pr.number }
    } catch (error) {
      // Não repetir POSTs após uma resposta perdida.
      await store.tx((db) => publicationFailed(db, policy, record))
      throw error
    }
  }

  async function cleanupRepair(task) {
    const p = await store.tx((db) => expireRepairs(db, task))
    const r = task.remote
    if (!r) return
    const preserve = () =>
      store.tx((db) => log(db, task.w, 'GitHub', 'Confira manualmente a branch temporária', r.branch))
    if (
      !sameBinding(p, r) ||
      !/^counter\/fix-[a-f0-9]{24}$/.test(r.branch) ||
      !sha(r.commit) ||
      r.branch === p.base
    )
      return preserve()
    const { call, defaultBranch } = await connect(r)
    if (r.branch === defaultBranch) return preserve()
    const unchanged = async () => {
      const branch = await call('/branches/' + r.branch, 'GET', undefined, true)
      return branch?.name === r.branch && branch.protected === false && branch.commit?.sha === r.commit
    }
    if (!(await unchanged())) return preserve()
    if (r.opening) {
      let draft
      if (r.number) draft = await call('/pulls/' + r.number)
      else {
        // Resposta perdida ao abrir o rascunho. Só continuar com uma correspondência inequívoca.
        const head = encodeURIComponent(r.repo.split('/')[0] + ':' + r.branch)
        const found = await call('/pulls?state=all&head=' + head)
        if (!Array.isArray(found) || found.length > 1) return preserve()
        draft = found[0]
      }
      if (draft) {
        if (
          !matches(draft, r) ||
          !Number.isSafeInteger(draft.number) ||
          (r.number && draft.number !== r.number)
        )
          return preserve()
        if (draft.state === 'open') {
          const closed = await call('/pulls/' + draft.number, 'PATCH', { state: 'closed' })
          if (closed.state !== 'closed' || !matches(closed, r)) return preserve()
        } else if (draft.state !== 'closed' || draft.merged) return preserve()
      }
    }
    if (!(await unchanged())) return preserve()
    await call('/git/refs/heads/' + r.branch, 'DELETE')
    await store.tx((db) => log(db, task.w, 'GitHub', 'Removeu branch temporária', r.branch))
  }
  return { publishRepair, cleanupRepair }
}
