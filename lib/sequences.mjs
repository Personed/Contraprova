import { matches, repetitionKey, validError, validateValue } from './measurement.mjs'
import { usesProfile, profileMetric } from './profiles.mjs'

const alphabet = 'ABCDE'
const orderCheck = (ok, message = 'Evidência de sequência inválida.') => {
  if (!ok) throw new TypeError(message)
}

export function checkOrders(orders, count) {
  orderCheck(Array.isArray(orders) && orders.length > 0, 'Informe as ordens de merge.')
  const letters = alphabet.slice(0, count)
  orderCheck(
    orders.every(
      (order) =>
        typeof order === 'string' && order.length === count && [...order].sort().join('') === letters,
    ),
    'Cada ordem precisa conter exatamente uma vez cada letra de ' + letters + '.',
  )
  orderCheck(new Set(orders).size === orders.length, 'Ordem de merge repetida.')
  return orders
}

export function checkRollbacks(rollbacks, count, irreversible) {
  const letters = alphabet.slice(0, count)
  const valid = (s) =>
    typeof s === 'string' &&
    s.length > 0 &&
    s.length <= count &&
    new Set(s).size === s.length &&
    [...s].every((letter) => letters.includes(letter))
  orderCheck(
    Array.isArray(rollbacks) && rollbacks.length > 0 && Array.from(rollbacks).every(valid),
    'Informe cada retirada com letras distintas de ' + letters + '.',
  )
  orderCheck(new Set(rollbacks).size === rollbacks.length, 'Plano de retirada repetido.')
  orderCheck(irreversible === undefined || valid(irreversible), 'Mudanças irreversíveis inválidas.')
}

// O alvo é o merge criado para a letra. Se o Git já tinha incorporado uma
// mudança, não há como atribuir a sua retirada a um merge independente.
export function revertTarget({ order, steps, irreversible }, letter, stopped) {
  const i = order.indexOf(letter) + 1
  const target = steps[i].commit !== steps[i - 1].commit ? (steps[i].commit ?? null) : null
  if (stopped || !steps.at(-1).commit) return { target, reason: 'blocked' }
  if (irreversible?.includes(letter)) return { target, reason: 'irreversible' }
  if (steps.some((step, j) => j && step.commit === steps[j - 1].commit))
    return { target, reason: 'not_merged' }
  return { target }
}

function prefixes(order) {
  const masks = [0]
  for (const letter of order) masks.push(masks.at(-1) | (1 << alphabet.indexOf(letter)))
  return masks
}

const sequenceFields = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).every((k) => keys.includes(k))

function measuredStep(row, report, oid) {
  const { commit, tree, value, error } = row
  const { contract, expected, repeat = 1 } = report
  orderCheck(oid(commit) && oid(tree))
  if (value === null) {
    orderCheck(error !== 'merge' && validError(error, contract))
    return { commit, tree, value, error }
  }
  orderCheck(error === undefined && (contract || Number.isSafeInteger(value)))
  return { commit, tree, value: contract ? validateValue(value, contract, expected, repeat) : value }
}

function validateRollbacks(sequence, report, oid) {
  const { rollbacks, irreversible } = sequence
  orderCheck(Array.isArray(rollbacks))
  checkRollbacks(
    rollbacks.map((plan) => plan?.order),
    sequence.order.length,
    irreversible,
  )
  return rollbacks.map((plan) => {
    orderCheck(sequenceFields(plan, ['order', 'elapsedMs', 'steps']))
    const { order, elapsedMs, steps } = plan
    orderCheck(
      Number.isSafeInteger(elapsedMs) &&
        elapsedMs >= 0 &&
        Number.isSafeInteger(elapsedMs + sequence.elapsedMs),
    )
    orderCheck(Array.isArray(steps) && steps.length === order.length)
    const commits = new Set(sequence.steps.map((step) => step.commit))
    let mask = sequence.steps.at(-1).mask
    let stopped = false
    const clean = [...order].map((letter, index) => {
      mask &= ~(1 << alphabet.indexOf(letter))
      const { target, reason } = revertTarget(sequence, letter, stopped)
      const step = steps[index]
      orderCheck(
        sequenceFields(step, ['mask', 'target', 'commit', 'tree', 'value', 'error']) &&
          step.mask === mask &&
          step.target === target,
      )
      if (reason || step.error === 'conflict' || step.error === 'revert') {
        orderCheck(
          (!reason || step.error === reason) &&
            step.value === null &&
            step.commit === undefined &&
            step.tree === undefined,
        )
        stopped = true
        return { mask, target, value: null, error: step.error }
      }
      orderCheck(!commits.has(step.commit))
      commits.add(step.commit)
      return { mask, target, ...measuredStep(step, report, oid) }
    })
    return { order, elapsedMs, steps: clean }
  })
}

// Apenas evidência. O veredito, o custo comparado e os sinais são derivados de novo
// ao abrir um relatório. Um upload não atesta que o remetente executou o Git.
export function validateSequences(report) {
  const { sequences, commits, branches, repeat = 1 } = report
  const n = branches.length
  orderCheck(Array.isArray(sequences) && sequences.length <= 120)
  checkOrders(
    sequences.map((s) => s?.order),
    n,
  )
  const oid = (s) =>
    typeof s === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s) && s.length === commits[0].length
  orderCheck(Array.isArray(commits) && commits.length === n + 1 && commits.every(oid))
  orderCheck(Number.isInteger(repeat) && repeat >= 1 && repeat <= 5)
  return sequences.map((sequence) => {
    orderCheck(sequenceFields(sequence, ['order', 'steps', 'elapsedMs', 'rollbacks', 'irreversible']))
    const { order, steps, elapsedMs, irreversible, rollbacks } = sequence
    orderCheck(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0)
    orderCheck(Array.isArray(steps) && steps.length === n + 1)
    let stopped = false
    const clean = prefixes(order).map((mask, index) => {
      const step = steps[index]
      const source = index ? commits[1 + alphabet.indexOf(order[index - 1])] : commits[0]
      orderCheck(
        sequenceFields(step, ['mask', 'source', 'commit', 'tree', 'value', 'error']) &&
          step.mask === mask &&
          step.source === source,
      )
      const { commit, tree, value, error } = step
      if (stopped || error === 'merge' || error === 'conflict') {
        orderCheck(
          index > 0 &&
            value === null &&
            commit === undefined &&
            tree === undefined &&
            (!stopped || error === 'blocked'),
        )
        stopped = true
        return { mask, source, value, error }
      }
      orderCheck(index > 0 || commit === source)
      return { mask, source, ...measuredStep(step, report, oid) }
    })
    const result = { order, steps: clean, elapsedMs }
    orderCheck(irreversible === sequences[0].irreversible)
    if (irreversible !== undefined) {
      orderCheck(rollbacks !== undefined)
      result.irreversible = irreversible
    }
    if (rollbacks !== undefined) result.rollbacks = validateRollbacks(sequence, report, oid)
    return result
  })
}

function stepResult(row, report) {
  if (row.value === null) return { status: 'unknown', reason: row.error }
  if (usesProfile(report.contract)) {
    const metric = profileMetric(row.value, report)
    if (metric.reason) return { status: 'unknown', reason: metric.reason }
    return { status: metric.passed ? 'passed' : 'failed', reading: metric.value }
  }
  return { status: matches(row.value, report) ? 'passed' : 'failed' }
}

// O tempo para capturar uma imagem e as amostras de aquecimento não são a
// medição comparada. Uma diferença observada sozinha não estabelece causalidade.
function comparisonKey(step, report) {
  if (step.status === 'unknown') return undefined
  return step.reading ?? repetitionKey(step.value, report)
}

function outcome(steps) {
  const failed = steps.filter((s) => s.status === 'failed').length
  const unknown = steps.filter((s) => s.status === 'unknown').length
  const conflict = steps.find((s) => s.reason === 'conflict')?.mask
  const status = failed ? 'failed' : unknown ? 'incomplete' : 'passed'
  return { status, failed, unknown, conflict }
}

function describe(order, steps, cost) {
  for (let i = 1; i < steps.length; i++) {
    if (steps[i - 1].status === 'failed' && steps[i].status === 'passed') steps[i].maskedBy = order[i - 1]
  }
  return { order, ...outcome(steps), steps, ...cost }
}

const severity = { passed: 0, incomplete: 1, failed: 2 }
function compareRisk(a, b) {
  return (
    severity[a.status] - severity[b.status] ||
    a.failed - b.failed ||
    a.unknown - b.unknown ||
    (a.elapsedMs ?? a.estimate) - (b.elapsedMs ?? b.estimate) ||
    (a.order < b.order ? -1 : a.order > b.order ? 1 : 0)
  )
}

function simulatedOrders(report, rows) {
  const result = []
  const visits = rows.map((row, index) => ({
    ...stepResult(row, report),
    mask: row.mask,
    value: row.value,
    evidence: '#/rows/' + index,
  }))
  const byMask = new Map(visits.map((step) => [step.mask, step]))
  const visit = (order, available) => {
    if (available.length) {
      for (const next of available) visit(order + next, available.replace(next, ''))
      return
    }
    const steps = prefixes(order).map((mask) => ({ ...byMask.get(mask) }))
    result.push(describe(order, steps, { estimate: steps.length * (report.repeat ?? 1) }))
  }
  visit('', alphabet.slice(0, report.branches.length))
  return result.sort(compareRisk)
}

// Comparar o mesmo conjunto em ordens distintas. Commit diferente por si só
// não significa código diferente. O identificador da árvore compara o conteúdo.
export function compareSequences(report) {
  const simulated = simulatedOrders(report, report.rows)
  const reached = new Map()
  const executed = (report.sequences || [])
    .map(({ order, steps, elapsedMs }, i) => {
      const reference = simulated.find((item) => item.order === order)
      const observations = steps.map((row, j) => {
        const step = { ...row, ...stepResult(row, report), evidence: '#/sequences/' + i + '/steps/' + j }
        const predicted = reference.steps[j]
        step.simulated = predicted.status
        step.matrixEvidence = predicted.evidence
        const key = comparisonKey(step, report)
        if (predicted.status !== 'unknown' && step.status !== 'unknown')
          step.different = key !== comparisonKey(predicted, report)
        if (row.tree || row.error === 'conflict') {
          const prefix = order.slice(0, j)
          const others = reached.get(row.mask) || []
          for (const other of others) {
            if (prefix === other.prefix) continue
            const prev = other.step
            const tree = prev.tree && step.tree && prev.tree !== step.tree
            const conflict = Boolean(prev.tree) !== Boolean(step.tree)
            const change = key !== undefined && other.key !== undefined && key !== other.key
            if (tree || conflict || change) {
              const cause = conflict ? 'conflict' : tree ? 'tree' : 'value'
              step.dependency ??= { cause, evidence: prev.evidence }
              prev.dependency ??= { cause, evidence: step.evidence }
            }
          }
          others.push({ prefix, step, key })
          reached.set(row.mask, others)
        }
        return step
      })
      return describe(order, observations, { elapsedMs, simulated: reference.status })
    })
    .sort(compareRisk)
  return { simulated, executed, plans: compareRollbacks(report, executed) }
}

function compareRollbacks(report, executed) {
  if (!report.sequences?.some((s) => s.rollbacks)) return []
  const matrix = new Map(
    report.rows.map((row, i) => [
      row.mask,
      {
        ...stepResult(row, report),
        value: row.value,
        evidence: '#/rows/' + i,
      },
    ]),
  )
  const plans = []
  for (const [i, sequence] of report.sequences.entries()) {
    const { order, irreversible } = sequence
    const delivery = executed.find((item) => item.order === order)
    for (const [j, plan] of (sequence.rollbacks || []).entries()) {
      const evidence = '#/sequences/' + i + '/rollbacks/' + j
      let previous = delivery.steps.at(-1)
      const steps = plan.steps.map((row, k) => {
        const predicted = matrix.get(row.mask)
        const step = {
          ...row,
          ...stepResult(row, report),
          letter: plan.order[k],
          evidence: evidence + '/steps/' + k,
          simulated: predicted.status,
          matrixEvidence: predicted.evidence,
        }
        if (step.status !== 'unknown' && predicted.status !== 'unknown')
          step.different = comparisonKey(step, report) !== comparisonKey(predicted, report)
        step.reopened = previous.status === 'passed' && step.status === 'failed'
        previous = step
        return step
      })
      plans.push({
        order,
        rollback: plan.order,
        irreversible,
        delivery,
        steps,
        evidence,
        ...outcome([...delivery.steps, ...steps]),
        withdrawal: outcome(steps).status,
        goal: steps.at(-1).mask,
        elapsedMs: delivery.elapsedMs + plan.elapsedMs,
      })
    }
  }
  plans.sort((a, b) => compareRisk(a, b) || a.rollback.localeCompare(b.rollback))
  // Retirar só D e retirar C+D têm objetivos diferentes. Uma alternativa
  // precisa preservar o conjunto solicitado e passar em todos os prefixos.
  const best = new Map()
  for (const plan of plans) {
    if (plan.status === 'passed' && !best.has(plan.goal))
      best.set(plan.goal, { order: plan.order, rollback: plan.rollback, evidence: plan.evidence })
  }
  for (const plan of plans) plan.recommendation = best.get(plan.goal) ?? null
  return plans
}

export function suggestedOrders(report) {
  const ranked = simulatedOrders(report, report.rows)
  const safe = ranked.find((s) => s.status === 'passed')
  const failing =
    ranked.find((s) => s.steps.some((step) => step.maskedBy)) || ranked.find((s) => s.status === 'failed')
  const orders = [safe, failing].filter(Boolean).map((s) => s.order)
  return orders.length ? orders : [ranked[0].order]
}
