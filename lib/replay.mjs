import { createHash } from 'node:crypto'
import { deliveryFormat, validateDeliveries } from './deliveries.mjs'

export function replayRevision({ id, incident, clock, deploy }, plan) {
  return createHash('sha256')
    .update(JSON.stringify([id, incident, clock, deploy, plan]))
    .digest('hex')
}

// O servidor e o executor validam o mesmo formato fechado. Só o executor usa o compilador.
function valid(ok) {
  if (!ok) throw Error('Plano de reprodução inválido.')
}
function exact(value, fields) {
  valid(value && typeof value === 'object' && !Array.isArray(value))
  valid(Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key)))
}
function list(values, min, max) {
  valid(Array.isArray(values) && values.length >= min && values.length <= max)
}
const column = (v) => typeof v === 'string' && /^c(?:[1-9]|1[0-6])$/.test(v)
const cell = (v) => v === null || (Number.isInteger(v) && Math.abs(v) <= 999999)
const parameter = (v) => cell(v) || v === 'clock'

export function validateReplay(plan) {
  if (plan?.format === deliveryFormat) return validateDeliveries(plan)
  exact(plan, ['format', 'kind', 'tables', 'migrations', 'probe'])
  valid(plan.format === 'counter/replay/1' && ['synthetic', 'redacted'].includes(plan.kind))
  list(plan.tables, 1, 4)
  const schema = new Map()
  let total = 0
  for (const item of plan.tables) {
    exact(item, ['table', 'columns', 'rows'])
    const { table, columns, rows } = item
    valid(typeof table === 'string' && /^t[1-4]$/.test(table) && !schema.has(table))
    list(columns, 1, 16)
    valid(columns.every(column) && new Set(columns).size === columns.length)
    list(rows, 1, 128)
    total += rows.length
    valid(total <= 128)
    for (const row of rows) {
      list(row, columns.length, columns.length)
      valid(row.every(cell))
    }
    schema.set(table, new Set(columns))
  }
  const changes = []
  function apply(ops, min) {
    list(ops, min, 8)
    const diff = []
    for (const entry of ops) {
      const { op, table, column: name, to, value } = entry
      const fields = ['op', 'table', 'column']
      valid(['add', 'drop', 'rename', 'set'].includes(op))
      if (op === 'rename') fields.push('to')
      if (op === 'add' || op === 'set') fields.push('value')
      exact(entry, fields)
      const names = schema.get(table)
      valid(names && column(name) && names.has(name) === (op !== 'add'))
      if (op === 'rename') valid(column(to) && !names.has(to))
      if (op === 'add' || op === 'set') valid(parameter(value))
      if (op === 'drop' || op === 'rename') names.delete(name)
      if (op === 'add' || op === 'rename') names.add(to ?? name)
      diff.push({ op, table, column: name, ...(op === 'rename' && { to }) })
    }
    changes.push(diff)
  }
  list(plan.migrations, 1, 8)
  for (const migration of plan.migrations) {
    exact(migration, ['up', 'down'])
    apply(migration.up, 1)
  }
  exact(plan.probe, ['table', 'column', 'expected'])
  const { table, column: target, expected } = plan.probe
  valid(schema.has(table) && column(target))
  const size = plan.tables.find((t) => t.table === table).rows.length
  list(expected, size, size)
  valid(expected.every(parameter))
  // Uma coluna ausente na consulta é um resultado do ensaio. A migração em si precisa ser válida.
  for (const migration of plan.migrations.toReversed()) apply(migration.down, 0)
  return { total, changes }
}

// Somente aliases verificados, inteiros limitados, NULL e o relógio virtual entram no SQL.
// Nenhum nome físico, expressão ou comando do cliente é interpolado.
export function compileReplay(plan, clock) {
  valid(plan?.format === 'counter/replay/1')
  validateReplay(plan)
  const epoch = Date.parse(clock)
  valid(typeof clock === 'string' && Number.isSafeInteger(epoch) && new Date(epoch).toISOString() === clock)
  const value = (v) => (v === null ? 'NULL' : v === 'clock' ? String(epoch) : String(v))
  const sql = [
    'BEGIN;',
    'SET LOCAL search_path = pg_temp, pg_catalog;',
    "SET LOCAL statement_timeout = '5s';",
    'CREATE TEMP TABLE history(step int, tbl text, pos int, data text, PRIMARY KEY(step,tbl,pos));',
    'CREATE TEMP TABLE verdict(result text);',
  ]
  for (const { table, columns, rows } of plan.tables) {
    sql.push(
      'CREATE TEMP TABLE ' +
        table +
        ' (_pos integer PRIMARY KEY, ' +
        columns.map((c) => c + ' bigint').join(',') +
        ');',
    )
    sql.push(
      'INSERT INTO ' +
        table +
        ' VALUES ' +
        rows.map((row, i) => '(' + [i, ...row.map(value)].join(',') + ')').join(',') +
        ';',
    )
  }
  let step = 0
  function capture() {
    for (const { table } of plan.tables)
      sql.push(
        'INSERT INTO history SELECT ' +
          step +
          ",'" +
          table +
          "', _pos, row_to_json(r)::text FROM " +
          table +
          ' r;',
      )
    step++
  }
  function apply(ops) {
    for (const { op, table, column, to, value: v } of ops) {
      const alter = 'ALTER TABLE ' + table + ' '
      if (op === 'add') sql.push(alter + 'ADD COLUMN ' + column + ' bigint;')
      if (op === 'drop') sql.push(alter + 'DROP COLUMN ' + column + ';')
      if (op === 'rename') sql.push(alter + 'RENAME COLUMN ' + column + ' TO ' + to + ';')
      if (op === 'add' || op === 'set')
        sql.push('UPDATE ' + table + ' SET ' + column + ' = ' + value(v) + ';')
    }
    capture()
  }
  capture()
  for (const migration of plan.migrations) apply(migration.up)
  const { table, column: target, expected } = plan.probe
  sql.push(
    'DO $probe$ BEGIN',
    'INSERT INTO verdict SELECT CASE WHEN array_agg(' +
      target +
      ' ORDER BY _pos) IS NOT DISTINCT FROM ARRAY[' +
      expected.map(value).join(',') +
      "]::bigint[] THEN 'match' ELSE 'mismatch' END FROM " +
      table +
      ';',
    "EXCEPTION WHEN undefined_column THEN INSERT INTO verdict VALUES ('missing_column'); END $probe$;",
  )
  for (const migration of plan.migrations.toReversed()) apply(migration.down)
  // Na volta, comparar cada linha com o estado anterior à ida correspondente.
  // row_to_json mantém a ordem física e os nulos. Só saem contagens e vereditos.
  const n = plan.migrations.length
  sql.push(
    "SELECT jsonb_build_object('probe',(SELECT result FROM verdict),",
    "'changed',jsonb_agg(changed ORDER BY step),",
    "'restored',jsonb_agg(restored ORDER BY step) FILTER (WHERE step > " + n + ')) AS report',
    'FROM (SELECT h.step,count(*) FILTER (WHERE h.data <> prev.data) AS changed,',
    'bool_and(h.data = orig.data) AS restored FROM history h',
    'JOIN history prev ON (prev.step,prev.tbl,prev.pos)=(h.step-1,h.tbl,h.pos)',
    'JOIN history orig ON (orig.step,orig.tbl,orig.pos)=(' + 2 * n + '-h.step,h.tbl,h.pos)',
    'WHERE h.step>0 GROUP BY h.step) AS diffs;',
    'ROLLBACK;',
  )
  return sql.join('\n') + '\n'
}

// Projeção independente da execução SQL. Nunca serializar a testemunha no relatório.
// A posição da coluna importa, inclusive quando o down restaura os mesmos valores.
function projectMigration(plan) {
  const rows = new Map(
    plan.tables.map(({ table, columns, rows }) => [
      table,
      rows.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i]]))),
    ]),
  )
  const snapshot = () => [...rows.values()].flat().map((row) => JSON.stringify(row))
  const changed = [],
    restored = [],
    history = []
  let previous = snapshot()
  function apply(operations) {
    for (const { op, table, column, value, to } of operations) {
      const items = rows.get(table)
      for (const [i, row] of items.entries()) {
        if (op === 'rename')
          items[i] = Object.fromEntries(Object.entries(row).map(([k, v]) => [k === column ? to : k, v]))
        else if (op === 'drop') delete row[column]
        else row[column] = value
      }
    }
    const after = snapshot()
    changed.push(after.filter((value, i) => value !== previous[i]).length)
    previous = after
  }
  for (const migration of plan.migrations) {
    history.push(previous)
    apply(migration.up)
  }
  const { table, column, expected } = plan.probe
  const items = rows.get(table)
  const index = items.findIndex((row, i) => row[column] !== expected[i])
  const probe = !Object.hasOwn(items[0], column) ? 'missing_column' : index < 0 ? 'match' : 'mismatch'
  const mismatch = probe === 'mismatch' ? [index, items[index][column]] : null
  let loss = null
  for (const migration of plan.migrations.toReversed()) {
    const original = history.pop()
    apply(migration.down)
    const row = previous.findIndex((value, j) => value !== original[j])
    restored.push(row < 0)
    if (row >= 0 && !loss) {
      const before = Object.entries(JSON.parse(original[row]))
      const after = Object.entries(JSON.parse(previous[row]))
      const pos = before.findIndex(([name, v], i) => name !== after[i]?.[0] || v !== after[i]?.[1])
      const at = pos < 0 ? before.length : pos
      loss = [row, before[at], after[at]]
    }
  }
  return { report: { probe, changed, restored }, witness: JSON.stringify([probe, mismatch, loss]) }
}

export function confirmsMigration(plan, { changed, probe, restored }) {
  return JSON.stringify(projectMigration(plan).report) === JSON.stringify({ probe, changed, restored })
}

// Retirar primeiro migrações inteiras, depois operações. Manter a primeira
// divergência, a etapa que perdeu dados e o resultado de cada volta conservada.
export function reduceMigration(plan) {
  validateReplay(plan)
  const original = projectMigration(plan)
  const reversals = original.report.restored.toReversed()
  const loss = reversals.lastIndexOf(false)
  if (original.report.probe === 'match' && loss < 0) return null
  let steps = plan.migrations.map((migration, id) => ({ id, migration }))
  let reduced = null
  // Limitar o trabalho síncrono na API mesmo no maior plano permitido.
  let budget = 256
  function attempt(next) {
    if (budget-- <= 0) return false
    if (!next.length || (loss >= 0 && !next.some((s) => s.id === loss))) return false
    const candidate = { ...plan, migrations: next.map((s) => s.migration) }
    try {
      validateReplay(candidate)
    } catch {
      return false // Outra operação ainda depende do alias removido.
    }
    const { report, witness } = projectMigration(candidate)
    if (witness !== original.witness) return false
    if (next.some(({ id }, i) => report.restored[next.length - 1 - i] !== reversals[id])) return false
    steps = next
    reduced = { plan: candidate, report }
    return true
  }
  function removeOperation(i, phase, j) {
    const { id, migration } = steps[i]
    const shorter = { ...migration, [phase]: migration[phase].toSpliced(j, 1) }
    const replace = (migration) => attempt(steps.with(i, { id, migration }))
    if (replace(shorter)) return true
    // O down pode depender da própria operação removida, como no par add/drop.
    if (phase !== 'up' || !shorter.up.length) return false
    const op = migration.up[j]
    return migration.down.some(
      (undo, k) =>
        undo.table === op.table &&
        undo.column === (op.to ?? op.column) &&
        replace({ ...shorter, down: shorter.down.toSpliced(k, 1) }),
    )
  }
  let changed
  do {
    changed = false
    for (let i = steps.length - 1; i >= 0 && budget > 0; i--) {
      if (attempt(steps.toSpliced(i, 1))) {
        changed = true
        continue
      }
      for (const phase of ['up', 'down']) {
        for (let j = steps[i].migration[phase].length - 1; j >= 0 && budget > 0; j--) {
          if (removeOperation(i, phase, j)) changed = true
        }
      }
    }
  } while (changed && budget > 0)
  return reduced
}
