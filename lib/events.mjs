// O perfil usa apenas o relógio fornecido pelo adaptador. Nenhum temporizador ou código da regra é executado.
const eventLabel = (s) => typeof s === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,31}$/.test(s)
const onlyFields = (v, keys) =>
  v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k))
const minimum = (step) => step.min ?? (step.max === 0 ? 0 : 1)
const maximum = (step) => step.max ?? 1
const millis = (v) => Number.isSafeInteger(v) && v >= 0
const traceLimit = 24

function requireEvent(ok, code = 'invalid_output') {
  if (!ok) throw Object.assign(new TypeError(code), { code })
}

export function validateEventPolicy(policy) {
  requireEvent(onlyFields(policy, ['clock', 'ids', 'order', 'steps']))
  const { clock, ids, order, steps } = policy
  requireEvent(clock === 'relative-ms' && ids === 'alias' && ['strict', 'partial'].includes(order))
  requireEvent(Array.isArray(steps) && steps.length > 0 && steps.length <= 16)
  const earlier = new Map(),
    transitions = new Map()
  let required = 0
  for (const step of steps) {
    requireEvent(onlyFields(step, ['name', 'id', 'min', 'max', 'from', 'to', 'after']))
    const { name, id, from, to, after = [] } = step
    requireEvent(eventLabel(name) && !earlier.has(name) && (id === undefined || eventLabel(id)))
    const min = minimum(step),
      max = maximum(step)
    requireEvent(
      Number.isInteger(min) && Number.isInteger(max) && min >= 0 && min <= max && max <= traceLimit,
    )
    requireEvent(step.min !== null && step.max !== null)
    required += min
    // A declaração é uma ordenação topológica. Não aceitar ciclos, referências ambíguas ou prazos sem origem.
    requireEvent(Array.isArray(after) && after.length <= earlier.size)
    const dependencies = new Set()
    for (const edge of after) {
      requireEvent(onlyFields(edge, ['event', 'withinMs']))
      const parent = earlier.get(edge.event)
      requireEvent(parent?.min > 0 && max > 0 && !dependencies.has(edge.event))
      requireEvent(edge.withinMs === undefined || millis(edge.withinMs))
      dependencies.add(edge.event)
    }
    const ancestors = new Set(dependencies)
    for (const parent of dependencies)
      for (const ancestor of earlier.get(parent).ancestors) ancestors.add(ancestor)
    if (from !== undefined || to !== undefined) {
      requireEvent(id && eventLabel(from) && eventLabel(to) && min === 1 && max === 1)
      const previous = transitions.get(id)
      if (previous) requireEvent(previous.to === from && (order === 'strict' || ancestors.has(previous.name)))
      transitions.set(id, step)
    }
    earlier.set(name, { min, ancestors })
  }
  requireEvent(required > 0 && required <= traceLimit)
}

// Projetar somente vocabulário aprovado, instante relativo e igualdade entre identificadores.
// A ordem de declaração estabiliza os apelidos mesmo quando dois fluxos independentes se intercalam.
export function normalizeTrace(trace, policy) {
  requireEvent(trace?.complete === true && Array.isArray(trace.events), 'missing_value')
  requireEvent(trace.events.length <= traceLimit, 'output_limit')
  const steps = new Map(policy.steps.map((step) => [step.name, step]))
  const states = new Set(policy.steps.filter((s) => s.from).flatMap((s) => [s.from, s.to]))
  const aliases = new Map()
  for (const step of policy.steps) {
    if (!step.id) continue
    for (const event of trace.events) {
      if (event?.name !== step.name) continue
      const id = event.id
      requireEvent(id != null && id !== '', 'missing_value')
      requireEvent(
        (typeof id === 'string' && id.trim().length && id.length <= 128) || Number.isSafeInteger(id),
      )
      if (!aliases.has(id)) aliases.set(id, '#' + (aliases.size + 1))
    }
  }
  let previous = 0
  const events = trace.events.map((event) => {
    requireEvent(event?.name != null && event.at != null, 'missing_value')
    requireEvent(
      typeof event.name === 'string' && event.name.length > 0 && millis(event.at) && event.at >= previous,
    )
    previous = event.at
    const step = steps.get(event.name)
    const result = { name: step?.name ?? '?', at: event.at - trace.events[0].at }
    if (step?.id) result.id = aliases.get(event.id)
    if (step?.from) {
      for (const field of ['from', 'to']) {
        requireEvent(event[field] != null && event[field] !== '', 'missing_value')
        requireEvent(typeof event[field] === 'string')
        result[field] = states.has(event[field]) ? event[field] : '?'
      }
    }
    return result
  })
  return { complete: true, events }
}

// As posições começam em 1. A ausência é constatada ao encerrar a captura.
export function eventDifference({ events }, policy) {
  const { steps, order } = policy
  const named = new Map(steps.map((s) => [s.name, s]))
  const seen = new Map(steps.map((s) => [s.name, []]))
  const closed = new Map(),
    bindings = new Map(),
    owners = new Map()
  const missing = (step) => ({
    reason: 'missing',
    event: step.name,
    index: events.length + 1,
    positions: [],
    expected: step.name + ' · mínimo ' + minimum(step),
    observed: 'Fim da captura · ' + seen.get(step.name).length,
  })
  for (const [i, event] of events.entries()) {
    const index = i + 1,
      { name, id } = event
    const diff = (reason, positions, expected, observed) => ({
      reason,
      event: name,
      index,
      positions,
      expected,
      observed,
    })
    const step = named.get(name)
    if (!step) return diff('unexpected', [index], 'Evento declarado', 'Evento fora da política')
    const positions = seen.get(name)
    if (maximum(step) === 0) return diff('forbidden', [index], 'Ausência de ' + name, name + ' observado')
    if (positions.length >= maximum(step))
      return diff(
        'duplicate',
        [...positions, index],
        name + ' · máximo ' + maximum(step),
        name + ' · ' + (positions.length + 1),
      )
    // Depois de um sucessor, nem uma retentativa permitida pode voltar ao predecessor.
    const successor = closed.get(name)
    if (successor)
      return diff(
        'order',
        [successor.index, index],
        name + ' antes de ' + successor.name,
        successor.name + ' antes de ' + name,
      )
    const predecessors =
      order === 'strict'
        ? steps.slice(0, steps.indexOf(step))
        : (step.after ?? []).map((edge) => named.get(edge.event))
    for (const parent of predecessors) {
      const prior = parent.name
      if (seen.get(prior).length < minimum(parent)) {
        const later = events.findIndex((e, j) => j > i && e.name === prior)
        if (later < 0) return missing(parent)
        return diff('order', [index, later + 1], prior + ' antes de ' + name, name + ' antes de ' + prior)
      }
      if (!closed.has(prior)) closed.set(prior, { index, name })
    }
    if (step.id) {
      const bound = bindings.get(step.id),
        owner = owners.get(id)
      if (bound && bound.id !== id)
        return diff('identity', [bound.index, index], 'Mesmo identificador', 'Identificadores diferentes')
      if (owner && owner.symbol !== step.id)
        return diff('identity', [owner.index, index], 'Identificadores distintos', 'Mesmo identificador')
      if (!bound) {
        bindings.set(step.id, { id, index })
        owners.set(id, { symbol: step.id, index })
      }
    }
    if (step.from && (event.from !== step.from || event.to !== step.to))
      return diff('transition', [index], step.from + ' → ' + step.to, event.from + ' → ' + event.to)
    for (const { event: source, withinMs } of step.after ?? []) {
      if (withinMs === undefined) continue
      const first = seen.get(source)[0]
      const elapsed = event.at - events[first - 1].at
      if (elapsed > withinMs)
        return diff(
          'deadline',
          [first, index],
          source + ' → ' + name + ' em até ' + withinMs + ' ms',
          elapsed + ' ms',
        )
    }
    positions.push(index)
  }
  const absent = steps.find((s) => seen.get(s.name).length < minimum(s))
  return absent ? missing(absent) : null
}

// A comparação de repetições nunca muda a ordem usada para decidir o veredito.
export function traceKey(trace, policy) {
  if (policy.order === 'strict' || eventDifference(trace, policy)) return trace
  const { events } = trace
  const groups = policy.steps.map((step) => events.filter((e) => e.name === step.name))
  const timed = new Set()
  for (const step of policy.steps)
    for (const edge of step.after ?? [])
      if (edge.withinMs !== undefined) {
        timed.add(edge.event)
        timed.add(step.name)
      }
  return {
    times: events.map((e) => e.at),
    groups: groups.map((group) =>
      group.map(({ at, ...event }) => (timed.has(event.name) ? { ...event, at } : event)),
    ),
  }
}
