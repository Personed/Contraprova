// Simuladores do executor. A única entrada é a agenda validada. Os efeitos
// observados são determinados pelo PostgreSQL, sem copiar o veredito do modelo.
import { analyzeDeliveries } from './deliveries.mjs'

function statements(sequence, policy, run) {
  const reads = new Map()
  return sequence.map((event, i) => {
    const { delivery, copy, action, version, target, service } = event
    const actor = delivery + '/' + copy
    const step = i + 1
    const resource = Number(target.slice(1))
    const webhook = service === 'webhook'
    const backend = webhook ? 1 : 0
    const log = 'INSERT INTO sim_log (run,step,effect) SELECT ' + run + ',' + step + ','
    if (action === 'unavailable' || action === 'lost_ack') return log + "'retry';"
    if (action === 'read') {
      reads.set(actor, step)
      return (
        log +
        'CASE WHEN EXISTS (SELECT 1 FROM sim_receipts WHERE (run,backend,resource,version)=(' +
        [run, backend, resource, version].join(',') +
        ")) THEN 'seen' ELSE 'fresh' END;"
      )
    }
    const condition =
      policy.write === 'check'
        ? ' WHERE EXISTS (SELECT 1 FROM sim_log WHERE run=' +
          run +
          ' AND step=' +
          reads.get(actor) +
          " AND effect='fresh')"
        : ''
    // O recibo é a própria escrita no livro de lançamentos. No webhook, a
    // aplicação ao recurso ainda depende da comparação de versões no UPSERT.
    const insert =
      'WITH accepted AS (INSERT INTO sim_receipts SELECT ' +
      [run, backend, resource, version].join(',') +
      condition +
      ' ON CONFLICT DO NOTHING RETURNING run,resource,version)'
    const guard = policy.webhook === 'version' ? ' WHERE sim_state.version < EXCLUDED.version' : ''
    const update = webhook
      ? ', updated AS (INSERT INTO sim_state SELECT * FROM accepted ON CONFLICT (run,resource) DO UPDATE SET version=EXCLUDED.version' +
        guard +
        ' RETURNING 1)'
      : ''
    return (
      insert +
      update +
      ' ' +
      log +
      'CASE WHEN EXISTS (SELECT 1 FROM ' +
      (webhook ? 'updated' : 'accepted') +
      ") THEN 'applied' ELSE 'ignored' END;"
    )
  })
}

export function deliveryProgram(plan) {
  const { sequence, reduction, policy } = analyzeDeliveries(plan)
  const setup = [
    'CREATE TEMP TABLE sim_log(run integer,step integer,effect text,PRIMARY KEY(run,step));',
    'CREATE TEMP TABLE sim_receipts(run integer,backend integer,resource integer,version integer);',
    policy.write === 'atomic'
      ? 'CREATE UNIQUE INDEX sim_once ON sim_receipts (run,backend,resource,version);'
      : '',
    'CREATE TEMP TABLE sim_state(run integer,resource integer,version integer,PRIMARY KEY(run,resource));',
  ].join('\n')
  // O estado de cada execução é separado inclusive nas chaves de unicidade.
  const steps = statements(sequence, policy, 1)
  const reduced = reduction ? statements(reduction.sequence, policy, 2) : []
  const report =
    "SELECT jsonb_build_object('effects',jsonb_agg(effect ORDER BY step) FILTER (WHERE run=1)," +
    "'reduced',jsonb_agg(effect ORDER BY step) FILTER (WHERE run=2)) AS report FROM sim_log;"
  return { setup, steps, reduced, report }
}

export function compileDeliveries(plan) {
  const { setup, steps, reduced, report } = deliveryProgram(plan)
  return [
    'BEGIN;',
    'SET LOCAL search_path = pg_temp, pg_catalog;',
    "SET LOCAL statement_timeout = '5s';",
    setup,
    ...steps,
    ...reduced,
    report,
    'ROLLBACK;',
    '',
  ].join('\n')
}
