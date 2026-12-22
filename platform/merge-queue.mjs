import { hash, integer, line, requireThat as check } from './common.mjs'
import { ref } from './ref.mjs'

export const queueEnabled = (installation) =>
  ['read', 'write'].includes(installation.permissions?.merge_queues) &&
  installation.events?.includes('merge_group') === true

export const queuePrefix = (base) => 'refs/heads/gh-readonly-queue/' + base + '/'

// A referência temporária identifica a posição, não os commits avaliados.
// O número serve apenas para substituir uma referência anterior da mesma PR.
export function queueSlot(group) {
  const pr = group.ref.slice(queuePrefix(group.baseRef).length).match(/^pr-(\d+)-/)?.[1]
  return 'queue:' + hash(JSON.stringify([group.baseRef, pr || group.ref]))
}

export function groupOf(value, baseRef) {
  if (!value || ![baseRef, 'refs/heads/' + baseRef].includes(value.base_ref)) return null
  const name = line(value.head_ref, 512)
  const prefix = queuePrefix(baseRef)
  if (!name.startsWith(prefix) || !/^[\w.-]+$/.test(name.slice(prefix.length)) || name.includes('..'))
    return null
  const base = ref(value.base_sha)
  const sha = ref(value.head_sha)
  check(base !== sha && base.length === sha.length, 'Commits do grupo inválidos.')
  return { ref: name, baseRef, base, sha }
}

const membersQuery =
  'query CounterQueue($owner:String!,$name:String!,$branch:String!){' +
  'repository(owner:$owner,name:$name){databaseId mergeQueue(branch:$branch){entries(first:100){nodes{' +
  'id position headCommit{oid} pullRequest{number state isDraft baseRefName headRefOid headRepository{databaseId} author{login}}' +
  '}}}}}'

// A fila pode conter grupos posteriores. Nunca usar a lista de PRs abertos
// nem interpretar uma mensagem de commit como lista de autores autorizados.
async function readMembers(p, group, query) {
  const [owner, name] = p.github.repo.split('/')
  const response = await query({ query: membersQuery, variables: { owner, name, branch: p.base } })
  const repo = response.data?.repository
  const nodes = repo?.mergeQueue?.entries?.nodes
  check(
    !response.errors?.length &&
      repo?.databaseId === p.github.repoId &&
      Array.isArray(nodes) &&
      nodes.length <= 100,
    'Não foi possível confirmar a fila do repositório.',
    502,
  )
  const entries = [...nodes].sort((a, b) => a.position - b.position)
  const matching = entries.filter((item) => item.headCommit?.oid === group.sha)
  if (!matching.length) return null
  check(matching.length === 1, 'Grupo ambíguo na fila.', 502)
  const prefix = entries.slice(0, entries.indexOf(matching[0]) + 1)
  const seen = new Set()
  return prefix.map((entry, index) => {
    const pr = entry.pullRequest
    check(
      Number.isSafeInteger(entry.position) &&
        [0, 1].includes(entries[0].position) &&
        entry.position === entries[0].position + index &&
        pr?.state === 'OPEN' &&
        pr.isDraft === false &&
        pr.baseRefName === p.base &&
        pr.headRepository?.databaseId === p.github.repoId &&
        !seen.has(pr.number),
      'A fila contém uma revisão ausente, externa ou inelegível.',
      409,
    )
    seen.add(pr.number)
    return {
      entry: line(entry.id, 256),
      pr: integer(pr.number, 1),
      sha: ref(pr.headRefOid),
      author: line(pr.author?.login, 80),
    }
  })
}

async function readRef(get, name) {
  const path = name.slice('refs/'.length).split('/').map(encodeURIComponent).join('/')
  const result = await get('/git/ref/' + path, { allowMissing: true })
  if (result === undefined) return null
  check(result.ref === name && result.object?.type === 'commit', 'Referência da fila divergente.', 502)
  return ref(result.object.sha)
}

export async function queueSnapshot(p, group, get, query, previous) {
  if (p.base !== group.baseRef) return null
  const current = async () =>
    (await readRef(get, group.ref)) === group.sha &&
    (await readRef(get, 'refs/heads/' + p.base)) === group.base
  if (!(await current())) return null
  const members = await readMembers(p, group, query)
  if (!members) return null
  const heads = [{ sha: group.sha, agent: 'Fila de merge', members }]
  const pool = hash(JSON.stringify([group, members]))
  const view = { base: group.base, heads, pool, partial: false, excluded: [], target: members.at(-1).pr }
  if (previous) return (await current()) ? view : null
  const diff = await get('/compare/' + group.base + '...' + group.sha)
  check(
    diff.status === 'ahead' &&
      diff.merge_base_commit?.sha === group.base &&
      Array.isArray(diff.files) &&
      diff.files.length <= 300,
    'Comparação da fila incompleta.',
    502,
  )
  // O GitHub limita a lista do compare a 300 arquivos. Não afirmar que a
  // auditoria está completa quando a resposta alcança esse teto.
  if (!(await current())) return null
  return { ...view, files: diff.files, unlisted: diff.files.length === 300 ? 1 : 0 }
}
