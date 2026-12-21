import { traceImpact } from '../lib/impact.mjs'
import { letters } from '../lib/matrix.mjs'
import { integer, line, object, requireThat as check } from './common.mjs'
import { bindings, impactAt } from './impact.mjs'

const byNumber = (a, b) => a - b
export function selectionPolicy(value) {
  const { budget = 5, pinned = [], excluded = [], reason = '' } = object(value)
  check(
    Object.keys(value).every((key) => ['budget', 'pinned', 'excluded', 'reason'].includes(key)),
    'Campo desconhecido na seleção de PRs.',
  )
  integer(budget, 1, 5)
  check(Array.isArray(pinned) && pinned.length < budget, 'Reserve uma vaga para o PR alvo.')
  check(Array.isArray(excluded) && excluded.length <= 100, 'Exclua no máximo 100 PRs.')
  const numbers = [...pinned, ...excluded].map((n) => integer(n, 1))
  check(new Set(numbers).size === numbers.length, 'Use cada PR uma vez, em uma única lista.')
  return {
    budget,
    pinned: pinned.toSorted(byNumber),
    excluded: excluded.toSorted(byNumber),
    reason: line(reason, 160, numbers.length ? 1 : 0),
  }
}

// Só mínimos medidos pelo executor identificam interação. Uma falha isolada
// ou a simples presença na mesma matriz não atribui risco aos demais PRs.
function interactions(p, target, runs) {
  const history = new Map()
  for (const { source, scope, summary } of runs) {
    if (source !== 'worker' || scope?.project !== p.id || scope.repo !== p.github.repoId) continue
    const related = new Set()
    for (const group of summary?.minimal || []) {
      if (typeof group !== 'string' || !Array.isArray(scope.participants)) continue
      const prs = group.split('+').map((letter) => scope.participants[letters.indexOf(letter)]?.pr)
      if (prs.includes(target)) for (const pr of prs) if (pr && pr !== target) related.add(pr)
    }
    for (const pr of related) history.set(pr, (history.get(pr) || 0) + 1)
  }
  return history
}

function footprint(files) {
  const paths = new Set()
  for (const { filename, previous_filename } of files) {
    if (filename) paths.add(filename)
    if (previous_filename) paths.add(previous_filename)
  }
  return { paths, contracts: new Map(), resources: new Map() }
}

// Unir as referências da base e do SHA do PR contempla remoções e adições.
// Para um mesmo vínculo, basta um caminho estático para dispensar a ressalva.
function includeImpact(result, snapshot, rules, cache = new Map()) {
  if (!snapshot) return
  for (const { path } of snapshot.files) {
    if (!result.paths.has(path)) continue
    if (!cache.has(path)) {
      const signals = []
      for (const { steps, uncertain } of traceImpact(snapshot, path, rules)) {
        const { kind, label, ruleId } = steps.at(-1)
        if (kind === 'rule') signals.push(['contracts', ruleId, uncertain])
        if (['event', 'table', 'route'].includes(kind))
          signals.push(['resources', kind + ':' + label, uncertain])
      }
      cache.set(path, signals)
    }
    for (const [kind, key, uncertain] of cache.get(path)) {
      const map = result[kind]
      map.set(key, uncertain && map.get(key) !== false)
    }
  }
}

function compare(target, other, history) {
  const score = { contracts: 0, resources: 0, history, files: 0, uncertain: false }
  for (const kind of ['contracts', 'resources']) {
    for (const [key, uncertain] of other[kind]) {
      if (!target[kind].has(key)) continue
      score[kind]++
      score.uncertain ||= uncertain || target[kind].get(key)
    }
  }
  for (const path of other.paths) if (target.paths.has(path)) score.files++
  return score
}

const priority = (a, b) =>
  b.contracts - a.contracts ||
  b.resources - a.resources ||
  b.history - a.history ||
  b.files - a.files ||
  a.pr - b.pr

async function rank(store, p, base, target, files, choices, readFiles) {
  const { rules, runs, snapshot } = await store.tx(async (db) => ({
    rules: await bindings(db, p),
    runs: await db.list('run', p.id, 60),
    snapshot: await impactAt(db, p, base),
  }))
  const history = interactions(p, target.pr, runs)
  const cache = new Map()
  const signals = async (sha, changed) => {
    const result = footprint(changed)
    includeImpact(result, snapshot, rules, cache)
    includeImpact(result, await store.tx((db) => impactAt(db, p, sha)), rules)
    return result
  }
  const origin = await signals(target.sha, files)
  const graph = origin.contracts.size > 0 || origin.resources.size > 0
  // Fora da transação, limitar chamadas simultâneas e descartar os patches.
  for (let i = 0; i < choices.length; i += 4) {
    await Promise.all(
      choices.slice(i, i + 4).map(async (candidate) => {
        const changes = await readFiles(candidate.pr)
        const other = graph ? await signals(candidate.sha, changes) : footprint(changes)
        Object.assign(candidate, compare(origin, other, history.get(candidate.pr) || 0))
        if (changes.length === 100) candidate.partial = true
      }),
    )
  }
  return graph
}

export async function selectGroup(store, p, base, target, pool, files, readFiles) {
  const { pinned = [], excluded = [], budget = 5 } = p.parallel ? p.selection || {} : { budget: 1 }
  const candidates = pool.map(({ pr, sha }) => ({ pr, sha })).sort((a, b) => a.pr - b.pr)
  const taken = new Set([target.sha])
  const selected = []
  const choices = []
  // Fixadas têm preferência até no desempate entre PRs com o mesmo commit.
  const fixed = (c) => pinned.includes(c.pr)
  for (const c of candidates.toSorted((a, b) => Number(fixed(b)) - Number(fixed(a)))) {
    if (excluded.includes(c.pr)) c.decision = 'excluded'
    else if (c.sha === base) c.decision = 'base'
    else if (taken.has(c.sha)) c.decision = 'duplicate'
    else {
      taken.add(c.sha)
      if (fixed(c)) {
        c.decision = 'pinned'
        selected.push(c.pr)
      } else choices.push(c)
    }
  }
  const slots = budget - 1 - selected.length
  const contested = slots > 0 && choices.length > slots
  // Mesmo quando todas as vizinhas cabem, a amostragem dos estados precisa
  // dos sinais. Preservar a ordem dos participantes para a prova exaustiva.
  const sampled = p.coverage && selected.length + Math.min(slots, choices.length) >= 3
  const ranked = Boolean(contested || sampled)
  const inputs = sampled
    ? [...candidates.filter((c) => c.decision === 'pinned'), ...(slots ? choices : [])]
    : choices
  const graph = ranked && (await rank(store, p, base, target, files, inputs, readFiles))
  if (contested) choices.sort(priority)
  for (const [index, c] of choices.entries()) {
    c.decision = index >= slots ? 'budget' : contested ? 'risk' : 'available'
    if (index < slots) selected.push(c.pr)
  }
  return {
    selected,
    excluded: candidates.filter((c) => !selected.includes(c.pr)).map((c) => c.pr),
    selection: {
      budget,
      states: 2 ** (selected.length + 1),
      ranked,
      graph,
      candidates,
      unavailable: pinned.filter((pr) => pr !== target.pr && !selected.includes(pr)),
    },
  }
}
