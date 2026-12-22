import { charge, decrypt, encrypt, hash, id, line, log, may, now, requireThat as check } from './common.mjs'
import { releaseJob } from './checks.mjs'
import { replayRevision, validateReplay } from '../lib/replay.mjs'
import { analyzeDeliveries, deliveryFormat } from '../lib/deliveries.mjs'

const scope = (p) => p.w + '/' + p.id
const time = async (db) => (db.clock ? (await db.clock()).getTime() : Date.now())
const aad = (p, s) => ['replay', scope(p), s.id, s.revision].join('/')
const metadata = ({ id, incident, revision, kind, expiresAt, clock, deploy, format }) => ({
  id,
  incident,
  revision,
  kind,
  expiresAt,
  clock,
  deploy,
  ...(format && { format }),
})

async function cancelPending(db, project, sourceId) {
  for await (const { id, value } of db.scan('queue', project)) {
    if (value.sourceId !== sourceId) continue
    const job = await db.get('job', project, id)
    if (job?.replay?.id !== sourceId) continue
    await releaseJob(db, job)
    await db.put('job', project, id, {
      ...job,
      status: 'canceled',
      finished: now(),
      note: 'Fonte descartada ou expirada.',
    })
  }
}

export async function expireReplays(db, at) {
  for (const row of await db.expiredReplaySources(at))
    await cancelPending(db, row.scope.split('/')[1], row.id)
}

async function discard(db, p, s) {
  await db.remove('replaySource', scope(p), s.id)
  await cancelPending(db, p.id, s.id)
}

async function active(db, p, s, at) {
  if (!s || !(Date.parse(s.expiresAt) > at)) return false
  const incident = await db.get('incident', scope(p), s.incident)
  return incident && Date.parse(incident.expiresAt) > at && incident.observedAt === s.clock
}

export async function replaySources(db, ctx, p, at) {
  if (ctx.role !== 'owner') return []
  const list = []
  for (const source of await db.list('replaySource', scope(p), 20)) {
    if (await active(db, p, source, at)) list.push(metadata(source))
    else await discard(db, p, source)
  }
  return list
}

export async function manageReplay(db, ctx, p, b, env) {
  may(ctx, 'owner')
  const key = scope(p)
  if (b.action === 'discard') {
    const source = await db.get('replaySource', key, line(b.sourceId, 24, 24))
    check(source, 'Fonte não encontrada.', 404)
    check(source.revision === b.revision, 'Versão divergente.', 409)
    await discard(db, p, source)
    await log(db, p.w, ctx.actor, 'Descartou fonte de reprodução', source.id)
    return { discarded: true }
  }
  check(b.action === 'authorize' && b.confirmed === true, 'Confirme a autorização desta versão.')
  const at = await time(db)
  const incident = await db.get('incident', key, line(b.incident, 64, 64))
  check(incident && Date.parse(incident.expiresAt) > at, 'Incidente indisponível.', 404)
  try {
    validateReplay(b.plan)
  } catch {
    check(false, 'Confira o plano, os aliases e os valores permitidos.')
  }
  await expireReplays(db, at)
  check((await db.count('replaySource', key)) < 20, 'Descarte uma versão antes de autorizar outra.', 409)
  const source = {
    id: id(),
    incident: incident.id,
    kind: b.plan.kind,
    ...(b.plan.format === deliveryFormat && { format: deliveryFormat }),
    clock: incident.observedAt,
    deploy: incident.deploy,
    expiresAt: new Date(Math.min(at + 86400000, Date.parse(incident.expiresAt))).toISOString(),
  }
  source.revision = replayRevision(source, b.plan)
  source.encrypted = encrypt(env.ENCRYPTION_KEY, aad(p, source), JSON.stringify(b.plan))
  await db.put('replaySource', key, source.id, source, Date.parse(source.expiresAt))
  await log(db, p.w, ctx.actor, 'Autorizou fonte de reprodução', source.id)
  return metadata(source)
}

export async function scheduleReplay(db, ctx, p, b) {
  may(ctx, 'owner')
  const source = await db.get('replaySource', scope(p), line(b.sourceId, 24, 24))
  check(await active(db, p, source, await time(db)), 'Fonte indisponível.', 404)
  check(b.revision === source.revision, 'Versão divergente.', 409)
  check(p.workerHash, 'Gere uma chave de executor primeiro.', 409)
  check(
    typeof b.requestId === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(b.requestId),
    'Identificador do pedido inválido.',
  )
  const key = hash(b.requestId)
  const fingerprint = hash(JSON.stringify(['replay', scope(p), source.id, source.revision]))
  const old = await db.get('jobRequest', p.id, key)
  if (old) {
    check(old.fingerprint === fingerprint, 'Pedido já utilizado.', 409)
    return { id: old.id, reused: true }
  }
  await charge(db, ctx.ws)
  const job = {
    id: id(),
    w: p.w,
    p: p.id,
    actor: ctx.actor,
    at: now(),
    status: 'waiting',
    attempts: 0,
    replay: metadata(source),
    heads: [],
    rules: [],
    request: [],
  }
  await db.put('job', p.id, job.id, job)
  await db.put('queue', p.id, job.id, { id: job.id, sourceId: source.id })
  await db.put('jobRequest', p.id, key, { fingerprint, id: job.id })
  await log(db, p.w, ctx.actor, 'Enfileirou reprodução', job.id)
  return { id: job.id }
}

// Nenhuma cópia do plano no trabalho, no histórico ou nos recibos. Revalidar a
// fonte em cada reserva, renovação e entrega, inclusive após a troca de executor.
export async function replaySource(db, p, job) {
  if (job.w !== p.w || job.p !== p.id) return null
  const source = await db.get('replaySource', scope(p), job.replay.id)
  if (!(await active(db, p, source, await time(db))) || source.revision !== job.replay.revision) return null
  return source
}

export async function readReplay(db, p, job, env) {
  const source = await replaySource(db, p, job)
  if (!source) return null
  const plan = JSON.parse(decrypt(env.ENCRYPTION_KEY, aad(p, source), source.encrypted))
  check(replayRevision(source, plan) === job.replay.revision, 'Versão da fonte inválida.', 409)
  return { ...metadata(source), plan }
}

// Uma aprovação ou proposta precisa ser coerente com a fonte autorizada. A projeção
// independente só interpreta as quatro operações fechadas, sem executar SQL na API.
export function confirmsMigration(plan, { changed, probe, restored }) {
  const rows = new Map(
    plan.tables.map(({ table, columns, rows }) => [
      table,
      rows.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i]]))),
    ]),
  )
  const snapshot = () => [...rows.values()].flat().map((row) => JSON.stringify(row))
  let previous = snapshot()
  let index = 0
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
    const count = after.filter((value, i) => value !== previous[i]).length
    previous = after
    return count === changed[index++]
  }
  const history = []
  for (const migration of plan.migrations) {
    history.push(previous)
    if (!apply(migration.up)) return false
  }
  const { table, column, expected } = plan.probe
  const items = rows.get(table)
  const observed = !Object.hasOwn(items[0], column)
    ? 'missing_column'
    : items.every((row, i) => row[column] === expected[i]) ? 'match' : 'mismatch'
  if (observed !== probe) return false
  for (const [i, migration] of plan.migrations.toReversed().entries()) {
    const original = history.pop()
    if (!apply(migration.down) || previous.every((value, j) => value === original[j]) !== restored[i]) return false
  }
  return true
}

function judgeDeliveries(plan, trials) {
  const model = analyzeDeliveries(plan)
  const invalid = 'Evidência de entregas inválida.'
  check(Array.isArray(trials) && trials.length === 2, invalid, 422)
  function observations(effects, sequence) {
    if (!sequence) return effects === null
    return (
      Array.isArray(effects) &&
      effects.length === sequence.length &&
      effects.every((effect, i) => {
        const action = sequence[i].action
        if (action === 'read') return ['fresh', 'seen'].includes(effect)
        if (action === 'write') return ['applied', 'ignored'].includes(effect)
        return effect === 'retry'
      })
    )
  }
  const reports = trials.map((trial) => {
    const { effects, reduced } = trial ?? {}
    check(
      observations(effects, model.sequence) &&
        observations(reduced, model.reduction?.sequence) &&
        Object.keys(trial).length === 2,
      invalid,
      422,
    )
    return JSON.stringify([effects, reduced])
  })
  const identity = { format: deliveryFormat, seed: model.seed, repetitions: 2 }
  if (reports[0] !== reports[1])
    return { status: 'incomplete', note: 'As duas sequências divergiram.', result: identity }
  // A API reconstrói a agenda completa e o caso reduzido. Não aceitar um
  // veredito enviado pelo executor nem promover uma sequência truncada.
  const effects = (s) => s.sequence.map((step) => step.effect)
  check(
    reports[0] === JSON.stringify([effects(model), model.reduction ? effects(model.reduction) : null]),
    invalid,
    422,
  )
  return {
    status: model.firstDivergence ? 'failed' : 'passed',
    note: model.firstDivergence
      ? 'Efeito divergente confirmado nas duas repetições.'
      : 'Entregas confirmadas sem efeitos duplicados ou regressão de versão.',
    result: { ...identity, ...model },
  }
}

export function judgeReplay(plan, trials) {
  if (plan.format === deliveryFormat) return judgeDeliveries(plan, trials)
  const { total, changes } = validateReplay(plan)
  const invalid = 'Resultado de reprodução inválido.'
  const n = plan.migrations.length
  check(Array.isArray(trials) && trials.length === 2, invalid, 422)
  const reports = trials.map((trial) => {
    const { probe, changed, restored } = trial ?? {}
    check(
      ['match', 'mismatch', 'missing_column'].includes(probe) &&
        Object.keys(trial).length === 3 &&
        Array.isArray(changed) &&
        changed.length === 2 * n &&
        changed.every((count) => Number.isInteger(count) && count >= 0 && count <= total) &&
        Array.isArray(restored) &&
        restored.length === n &&
        restored.every((value) => typeof value === 'boolean'),
      invalid,
      422,
    )
    return { probe, changed, restored }
  })
  if (JSON.stringify(reports[0]) !== JSON.stringify(reports[1]))
    return {
      status: 'incomplete',
      note: 'As duas repetições divergiram.',
      result: { repetitions: 2, probe: 'unstable', reversible: null },
    }
  const { probe, restored } = reports[0]
  const reversible = restored.every(Boolean)
  if (probe === 'match' && reversible) check(confirmsMigration(plan, reports[0]), invalid, 422)
  const note = {
    match: 'Consulta confirmada.',
    mismatch: 'Valores divergentes.',
    missing_column: 'Coluna ausente no esquema.',
  }[probe]
  return {
    status: probe === 'match' && reversible ? 'passed' : 'failed',
    note: note + (reversible ? ' Retorno integral.' : ' Perda de esquema ou dados na reversão.'),
    result: { ...reports[0], repetitions: 2, reversible, changes },
  }
}
