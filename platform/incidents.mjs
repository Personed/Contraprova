import { createHmac } from 'node:crypto'
import { incidentSources, projectIncidents, retentionMs } from '../lib/incidents.mjs'
import {
  choice,
  decrypt,
  encrypt,
  equal,
  hash,
  id,
  line,
  log,
  may,
  Problem,
  requireThat as check,
  token,
} from './common.mjs'
import { bindings } from './impact.mjs'
import { expireReplays, replaySources } from './replay.mjs'

const scope = (p) => p.w + '/' + p.id
const clock = async (db) => (db.clock ? (await db.clock()).getTime() : Date.now())
const aad = (p, channel) => ['incident', scope(p), channel.source, channel.id].join('/')
const authorized = (ok) => check(ok, 'Origem de incidente não autorizada.', 401)
const publicSource = ({ source, id, revision, sentryProject }) => ({
  source,
  revision,
  sentryProject,
  path: '/api/hooks/incidents/' + source + '/' + id,
})

export async function manageSource(db, ctx, p, body, env) {
  may(ctx, 'owner')
  const source = choice(body.source, incidentSources)
  const action = choice(body.action, ['create', 'rotate', 'revoke'])
  const key = scope(p)
  const old = await db.get('incidentSource', key, source)
  check(
    action === 'create' ? !old : old && old.revision === body.revision,
    'Origem alterada. Reabra a integração.',
    409,
  )
  if (old?.signer) await db.remove('incidentSigner', '', old.signer)
  const operation = { create: 'Conectou', rotate: 'Renovou', revoke: 'Revogou' }[action]
  await log(db, p.w, ctx.actor, operation + ' origem de incidentes', p.id + '/' + source)
  if (action === 'revoke') {
    await db.remove('incidentSource', key, source)
    await db.remove('incidentLink', '', old.id)
    return { revoked: true }
  }
  const channel = { source, id: old?.id ?? id(), revision: id() }
  const secret = source === 'sentry' ? line(body.secret, 256, 24) : 'cpi_' + token()
  if (source === 'sentry') {
    check(
      typeof body.sentryProject === 'string' && /^[1-9]\d{0,19}$/.test(body.sentryProject),
      'Informe o ID numérico do projeto no Sentry.',
    )
    channel.sentryProject = body.sentryProject
    // O Sentry assina o corpo, sem incluir a URL de destino. Não aceitar os mesmos
    // bytes assinados em dois projetos do Counter.
    channel.signer = hash(JSON.stringify([secret, channel.sentryProject]))
    check(
      !old || (old.sentryProject === channel.sentryProject && old.signer !== channel.signer),
      'Mantenha o projeto e informe um novo segredo.',
    )
    check(!(await db.get('incidentSigner', '', channel.signer)), 'Esta origem já está conectada.', 409)
    await db.put('incidentSigner', '', channel.signer, { id: channel.id })
  }
  if (source === 'sentry' || source === 'grafana')
    channel.encrypted = encrypt(env.ENCRYPTION_KEY, aad(p, channel), secret)
  else channel.digest = hash(secret)
  await db.put('incidentLink', '', channel.id, { w: p.w, p: p.id, source })
  await db.put('incidentSource', key, source, channel)
  return { ...publicSource(channel), key: source === 'sentry' ? undefined : secret }
}

function verify(channel, env, p, headers, raw, now) {
  if (channel.digest) {
    const secret = headers.authorization?.match(/^Bearer (cpi_[A-Za-z0-9_-]{43})$/)?.[1]
    authorized(secret && equal(hash(secret), channel.digest))
    return
  }
  const hmac = createHmac('sha256', decrypt(env.ENCRYPTION_KEY, aad(p, channel), channel.encrypted))
  let signature
  if (channel.source === 'grafana') {
    const ts = headers['x-counter-timestamp']
    authorized(/^\d{10}$/.test(ts) && Math.abs(now - Number(ts) * 1000) <= 300000)
    hmac.update(ts + ':')
    signature = headers['x-grafana-alerting-signature']
  } else {
    authorized(headers['sentry-hook-resource'] === 'error')
    signature = headers['sentry-hook-signature']
  }
  authorized(equal(hmac.update(raw).digest('hex'), signature))
}

async function references(db, p) {
  const revisions = await db.list('impactRevision', scope(p), 100)
  const approved = await bindings(db, p)
  return {
    deploys: revisions.map(({ sha }) => sha),
    bindings: approved
      .filter((b) => b.events.length)
      .map(({ id, ruleRevision, events }) => ({ ruleId: id, ruleRevision, events })),
  }
}

export async function expireIncidents(db) {
  const now = await clock(db)
  await db.clean('incident', now - retentionMs + 1)
  await db.clean('incidentBudget', now - 60000 + 1)
  await expireReplays(db, now)
  return now
}

export async function incidentPage(db, ctx, p, cursor) {
  may(ctx, 'viewer')
  const at = await expireIncidents(db)
  const page = await db.page('incident', scope(p), 25, cursor)
  const channels = ctx.role === 'owner' ? await db.list('incidentSource', scope(p), 4) : []
  return {
    ...page,
    ...(await references(db, p)),
    sources: channels.map(publicSource),
    replaySources: await replaySources(db, ctx, p, at),
  }
}

function decode(raw) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new Problem(400, 'JSON de incidente inválido.')
  }
}

// Autenticação, rotação, deduplicação e cota usam a mesma transação do projeto.
export async function receiveIncidents(db, env, route, headers, raw) {
  const [, source, channelId, stream] = route
  const link = await db.get('incidentLink', '', channelId)
  authorized(link?.source === source)
  const p = await db.tokenProject(link)
  authorized(p && p.w === link.w && p.id === link.p)
  const key = scope(p)
  const channel = await db.get('incidentSource', key, source)
  authorized(channel?.id === channelId && channel.source === source)
  const now = await clock(db)
  verify(channel, env, p, headers, raw, now)
  const payload = decode(raw)
  if (source === 'sentry') {
    const project = payload?.data?.error?.project
    authorized(
      (typeof project === 'string' || Number.isSafeInteger(project)) &&
        String(project) === channel.sentryProject,
    )
  }
  if (source === 'opentelemetry')
    check(
      Array.isArray(stream === 'logs' ? payload?.resourceLogs : payload?.resourceSpans),
      'Fluxo OTLP inválido.',
    )

  const context = await references(db, p)
  let signals
  try {
    signals = projectIncidents(source, payload, context, now)
  } catch (err) {
    if (err instanceof RangeError) throw new Problem(413, 'Lote de incidentes grande demais.')
    throw new Problem(400, 'Formato ou horário do incidente inválido.')
  }
  const entries = signals.map(({ identity, record }) => ({
    ...record,
    id: hash(JSON.stringify([key, source, identity])),
    receivedAt: new Date(now).toISOString(),
    expiresAt: new Date(Date.parse(record.observedAt) + retentionMs).toISOString(),
  }))
  let accepted = 0
  if (entries.length) {
    await db.clean('incident', now - retentionMs + 1)
    accepted = await db.insertIncidents(key, entries)
    if (accepted) {
      const last = await db.get('incidentBudget', key, 'minute')
      const window = last && now - last.start < 60000 ? last : { start: now, count: 0 }
      window.count += accepted
      check(window.count <= 60, 'Limite de incidentes por minuto atingido.', 429)
      check((await db.count('incident', key)) <= 1000, 'Limite de incidentes retidos atingido.', 429)
      await db.put('incidentBudget', key, 'minute', window, window.start)
    }
  }
  return source === 'opentelemetry' ? {} : { accepted, duplicates: entries.length - accepted }
}
