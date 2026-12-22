// Dois serviços fechados. O plano não contém URLs, cabeçalhos, payloads nem código.
export const deliveryFormat = 'counter/deliveries/1'

function check(ok) {
  if (!ok) throw Error('Plano de entregas inválido.')
}
function shape(value, required, optional = []) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(required.every((key) => Object.hasOwn(value, key)))
  check(Object.keys(value).every((key) => required.includes(key) || optional.includes(key)))
}
const integer = (v, min, max) => Number.isInteger(v) && v >= min && v <= max

export function validateDeliveries(plan) {
  shape(plan, ['format', 'kind', 'seed', 'policy', 'deliveries'])
  check(plan.format === deliveryFormat && ['synthetic', 'redacted'].includes(plan.kind))
  check(integer(plan.seed, 0, 0xffffffff))
  shape(plan.policy, ['write', 'webhook'])
  check(['always', 'check', 'atomic'].includes(plan.policy.write))
  check(['arrival', 'version'].includes(plan.policy.webhook))
  check(Array.isArray(plan.deliveries) && integer(plan.deliveries.length, 1, 12))
  const barriers = new Map()
  let attempts = 0
  for (const d of plan.deliveries) {
    shape(d, ['service', 'target', 'version', 'sentMs'], ['delayMs', 'copies', 'barrier', 'fault', 'retryMs'])
    check(['ledger', 'webhook'].includes(d.service))
    check(typeof d.target === 'string' && /^r[1-8]$/.test(d.target))
    check(integer(d.version, 1, 999999) && integer(d.sentMs, 0, 60000))
    if ('delayMs' in d) check(integer(d.delayMs, 0, 60000))
    if ('copies' in d) check(integer(d.copies, 1, 3))
    if ('fault' in d) {
      check(['before', 'after'].includes(d.fault) && integer(d.retryMs, 1, 60000))
    } else check(!('retryMs' in d))
    if ('barrier' in d) {
      check(typeof d.barrier === 'string' && /^b[1-8]$/.test(d.barrier))
      barriers.set(d.barrier, (barriers.get(d.barrier) ?? 0) + (d.copies ?? 1))
    }
    attempts += (d.copies ?? 1) + (d.fault ? 1 : 0)
  }
  check(attempts <= 24 && [...barriers.values()].every((count) => count >= 2))
}

// Sorteio apenas para desempate. Fixar os pesos antes da redução evita mudar a
// ordem relativa das demais entregas quando uma cópia é removida.
function expand(plan) {
  let state = plan.seed
  const rank = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state
  }
  return plan.deliveries.flatMap((d, i) =>
    Array.from({ length: d.copies ?? 1 }, (_, j) => ({
      delivery: i + 1,
      copy: j + 1,
      service: d.service,
      target: d.target,
      version: d.version,
      arrival: d.sentMs + (d.delayMs ?? 0),
      barrier: d.barrier,
      fault: j === 0 ? d.fault : undefined,
      retryMs: d.retryMs,
      rank: rank(),
      retryRank: rank(),
    })),
  )
}

function schedule(copies) {
  const ready = (c) => c.arrival + (c.fault === 'before' ? c.retryMs : 0)
  const release = new Map()
  for (const c of copies) {
    if (c.barrier) release.set(c.barrier, Math.max(ready(c), release.get(c.barrier) ?? 0))
  }
  const blocks = []
  for (const c of copies) {
    const { delivery, copy, service, target, version, barrier, fault } = c
    const add = (atMs, attempt, actions, waiting = false) => {
      const steps = actions.map((action) => ({
        delivery,
        copy,
        attempt,
        service,
        target,
        version,
        atMs,
        action,
        ...(waiting && { barrier }),
      }))
      blocks.push({
        atMs,
        rank: attempt === 1 ? c.rank : c.retryRank,
        readOnly: waiting && actions[0] === 'read',
        steps,
      })
    }
    if (fault === 'before') add(c.arrival, 1, ['unavailable'])
    const attempt = fault === 'before' ? 2 : 1
    const commit = barrier ? release.get(barrier) : ready(c)
    if (barrier) add(ready(c), attempt, ['read'], true)
    const actions = barrier ? ['write'] : ['read', 'write']
    if (fault === 'after') actions.push('lost_ack')
    add(commit, attempt, actions, Boolean(barrier))
    if (fault === 'after') add(commit + c.retryMs, 2, ['read', 'write'])
  }
  // Uma leitura sem barreira e sua escrita formam um bloco. Todas as leituras
  // sincronizadas do instante precisam terminar antes de liberar as escritas.
  blocks.sort((a, b) => a.atMs - b.atMs || Number(b.readOnly) - Number(a.readOnly) || a.rank - b.rank)
  return blocks.flatMap((b) => b.steps)
}

// Referência independente do SQL. A leitura pode envelhecer antes da escrita.
// A proteção atômica consulta o estado no momento de efetivar a entrega.
function execute(copies, policy) {
  const receipts = new Set()
  const versions = new Map()
  const reads = new Map()
  let firstDivergence = null
  const sequence = schedule(copies).map((step, index) => {
    const { service, target, version, action, delivery, copy, attempt, atMs } = step
    const key = [service, target, version].join('/')
    const actor = delivery + '/' + copy
    const duplicate = receipts.has(key)
    let effect = 'retry'
    if (action === 'read') {
      reads.set(actor, duplicate)
      effect = duplicate ? 'seen' : 'fresh'
    }
    if (action === 'write') {
      const previous = versions.get(target) ?? 0
      const stale = service === 'webhook' && version < previous
      const blocked = policy.write === 'atomic' ? duplicate : policy.write === 'check' && reads.get(actor)
      const outdated = service === 'webhook' && policy.webhook === 'version' && version <= previous
      effect = blocked || outdated ? 'ignored' : 'applied'
      receipts.add(key)
      if (effect === 'applied') {
        if (service === 'webhook') versions.set(target, version)
        if (!firstDivergence && (duplicate || stale)) {
          firstDivergence = {
            step: index + 1,
            delivery,
            copy,
            attempt,
            atMs,
            reason: duplicate ? 'duplicate_write' : 'stale_webhook',
            expectedEffect: 'ignored',
            actualEffect: effect,
          }
        }
      }
    }
    return { ...step, effect }
  })
  return { sequence, firstDivergence }
}

// Cada candidato começa vazio e recalcula as barreiras. Preservar a primeira
// escrita divergente, inclusive tentativa e instante, e não apenas o tipo de erro.
function reduce(copies, policy, original) {
  const target = original.firstDivergence
  let best = original,
    attempts = 0
  for (let i = 0; i < copies.length;) {
    const candidate = copies.toSpliced(i, 1)
    const replay = execute(candidate, policy)
    attempts++
    const hit = replay.firstDivergence
    if (hit && ['reason', 'delivery', 'copy', 'attempt', 'atMs'].every((k) => hit[k] === target[k])) {
      best = replay
      copies = candidate
      i = 0
    } else i++
  }
  return { ...best, attempts }
}

export function analyzeDeliveries(plan) {
  validateDeliveries(plan)
  const copies = expand(plan)
  const { policy, seed } = plan
  const original = execute(copies, policy)
  const reduction = original.firstDivergence ? reduce(copies, policy, original) : null
  return { seed, policy: { write: policy.write, webhook: policy.webhook }, ...original, reduction }
}
