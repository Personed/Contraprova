// Projeção independente do PostgreSQL. O servidor só interpreta as operações
// fechadas de counter/replay/1, sem executar SQL ou o código do projeto.
import { validateReplay } from '../lib/replay.mjs'
import { analyzeDeliveries, deliveryFormat } from '../lib/deliveries.mjs'
import { canonical } from '../lib/measurement.mjs'
import { requireThat as check } from './common.mjs'

function transform(row, { op, column, to, value }) {
  // Durante a redução um passo pode perder a coluna de que depende.
  if (Object.hasOwn(row, column) === (op === 'add') || (op === 'rename' && Object.hasOwn(row, to)))
    return null
  if (op === 'rename')
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k === column ? to : k, v]))
  if (op === 'drop') delete row[column]
  else row[column] = value
  return row
}

export function projectMigration(plan) {
  const tables = new Map(
    plan.tables.map(({ table, columns, rows }) => [
      table,
      rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]]))),
    ]),
  )
  const positions = [...tables].flatMap(([table, rows]) => rows.map((_, row) => ({ table, row })))
  // A ordem das colunas também faz parte da volta. Não ordenar as chaves aqui.
  const snapshot = () => [...tables.values()].flatMap((rows) => rows.map((row) => JSON.stringify(row)))
  const changed = [],
    restored = [],
    history = []
  let previous = snapshot()
  function apply(operations) {
    for (const op of operations) {
      const rows = tables.get(op.table)
      for (const [i, row] of rows.entries()) rows[i] = transform(row, op)
    }
    const after = snapshot()
    changed.push(after.filter((v, i) => v !== previous[i]).length)
    previous = after
  }
  for (const m of plan.migrations) {
    history.push(previous)
    apply(m.up)
  }
  const { table, column, expected } = plan.probe
  const rows = tables.get(table)
  const row = rows.findIndex((r, i) => r[column] !== expected[i])
  const probe = row < 0 ? 'match' : Object.hasOwn(rows[row], column) ? 'mismatch' : 'missing_column'
  let witness = row < 0 ? null : { table, row, reason: probe, value: rows[row][column] }
  for (const m of plan.migrations.toReversed()) {
    const before = history.pop()
    apply(m.down)
    const index = previous.findIndex((v, i) => v !== before[i])
    restored.push(index < 0)
    if (index >= 0 && !witness)
      witness = {
        ...positions[index],
        reason: 'irreversible',
        migration: m,
        before: before[index],
        after: previous[index],
      }
  }
  return { probe, changed, restored, witness }
}

const same = (x, y) => canonical(x) === canonical(y)
const format = 'counter/incident/1'

// As quatro operações agem em cada linha isoladamente. Preservar a primeira
// linha divergente, a consulta ou a volta e os números das migrações originais.
function migrationCase(plan, result) {
  const { probe, changed, restored, witness } = projectMigration(plan)
  check(
    witness && probe === result.probe && same(changed, result.changed) && same(restored, result.restored),
    'A divergência de esquema não foi confirmada.',
    409,
  )
  const { table, row, reason } = witness
  const from = plan.tables.find((t) => t.table === table)
  const rollback = reason === 'irreversible'
  const target = plan.migrations.indexOf(witness.migration) + 1
  // Na primeira volta divergente as posteriores já restauraram seus estados.
  // Usar a linha imediatamente anterior à ida desta migração.
  const initial = rollback
    ? JSON.parse(witness.before)
    : Object.fromEntries(from.columns.map((c, i) => [c, from.rows[row][i]]))
  let path = []
  for (const [i, m] of plan.migrations.entries()) {
    if (rollback && i + 1 !== target) continue
    for (const direction of rollback ? ['up', 'down'] : ['up']) {
      for (const op of m[direction]) if (op.table === table) path.push({ index: i + 1, direction, op })
    }
  }
  function reproduces(candidate) {
    let state = { ...initial }
    for (const step of candidate) {
      state = transform(state, step.op)
      if (!state) return false
    }
    return rollback ? JSON.stringify(state) === witness.after : state[plan.probe.column] === witness.value
  }
  check(reproduces(path), 'A linha isolada não confirma a divergência.', 409)
  for (let i = 0; i < path.length;) {
    const candidate = path.toSpliced(i, 1)
    if (reproduces(candidate)) {
      path = candidate
      i = 0
    } else i++
  }
  const symbols = new Map()
  function symbol(value) {
    if (value === null || value === 'clock') return value
    if (!symbols.has(value)) symbols.set(value, 'v' + (symbols.size + 1))
    return symbols.get(value)
  }
  const input = {
    format,
    kind: 'migration',
    table,
    columns: Object.keys(initial),
    initial: Object.values(initial).map(symbol),
  }
  input.steps = path.map(({ index, direction, op }) => {
    const step = [index, direction, op.op, op.column]
    if (op.to) step.push(op.to)
    if (Object.hasOwn(op, 'value')) step.push(symbol(op.value))
    return step
  })
  if (rollback) input.restore = target
  else {
    input.through = plan.migrations.length
    input.column = plan.probe.column
    input.reference = symbol(plan.probe.expected[row])
  }
  return {
    input,
    reason,
    expected: rollback ? { restored: true } : { probe: 'match' },
    observed: rollback ? { restored: false } : { probe },
  }
}

function deliveryCase(plan, result) {
  const model = analyzeDeliveries(plan)
  const reduced = model.reduction
  check(
    reduced && same(result, { format: deliveryFormat, repetitions: 2, ...model }),
    'A redução não confirma o primeiro efeito divergente.',
    409,
  )
  const steps = reduced.sequence.map(({ effect, ...step }) => step)
  const receipts = new Set(),
    versions = new Map()
  const writes = reduced.sequence.filter((step) => step.action === 'write')
  const expected = writes.map(({ service, target, version }) => {
    const key = [service, target, version].join('/')
    if (receipts.has(key) || (service === 'webhook' && version <= (versions.get(target) ?? 0)))
      return 'ignored'
    receipts.add(key)
    if (service === 'webhook') versions.set(target, version)
    return 'applied'
  })
  return {
    input: { format, kind: 'deliveries', seed: plan.seed, steps },
    reason: reduced.firstDivergence.reason,
    expected: { writes: expected },
    observed: { writes: writes.map((w) => w.effect) },
  }
}

export function incidentScenario(plan, result) {
  validateReplay(plan)
  check(result?.repetitions === 2, 'São necessárias duas reproduções estáveis.', 409)
  return plan.format === deliveryFormat ? deliveryCase(plan, result) : migrationCase(plan, result)
}
