// A prévia no navegador e a ingestão projetam os mesmos campos por lista de permissão.
// A identidade transitória serve só para deduplicar. Nunca faz parte da prévia ou do envelope.
export const incidentSources = ['opentelemetry', 'sentry', 'grafana', 'datadog']
export const incidentBytes = 128 * 1024
export const retentionMs = 7 * 86400000
const environments = ['production', 'staging', 'development', 'test']
const transitions = {
  Triggered: 'error',
  'Re-Triggered': 'error',
  Warn: 'warning',
  'Re-Warn': 'warning',
  'No Data': 'no_data',
  'Re-No Data': 'no_data',
  Recovered: 'recovered',
  Renotify: 'reminder',
}

function requireField(valid) {
  if (!valid) throw new TypeError('Formato ou horário do incidente inválido.')
}
function limit(count) {
  if (count > 25) throw new RangeError('O lote excede 25 registros.')
}
function decimal(value) {
  requireField(typeof value === 'string' || Number.isSafeInteger(value))
  requireField(/^\d{1,20}$/.test(value))
  return String(value)
}
function hex(value, length) {
  requireField(typeof value === 'string' && value.length === length && /^[a-f\d]+$/i.test(value))
  return value.toLowerCase()
}
function instant(value) {
  requireField(
    typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value),
  )
  const time = Date.parse(value)
  requireField(Number.isFinite(time))
  return time
}
function sentry(payload) {
  const error = payload.data?.error
  requireField(payload.action === 'created' && typeof error?.timestamp === 'number')
  const tag = (key) =>
    Array.isArray(error.tags) && error.tags.find((pair) => Array.isArray(pair) && pair[0] === key)?.[1]
  return [
    {
      identity: [decimal(error.project), hex(error.event_id, 32)],
      time: Math.round(error.timestamp * 1000),
      signal: 'error',
      environment: error.environment ?? tag('environment'),
      sha: error.release?.version ?? error.release ?? tag('release'),
      event: tag('counter.event'),
    },
  ]
}
function grafana({ alerts }) {
  requireField(Array.isArray(alerts) && alerts.length)
  limit(alerts.length)
  return alerts.map(({ status, startsAt, endsAt, fingerprint, labels }) => {
    requireField(status === 'firing' || status === 'resolved')
    const start = instant(startsAt)
    const time = status === 'firing' ? start : instant(endsAt)
    requireField(time >= start)
    return {
      identity: [hex(fingerprint, 16), start, status],
      time,
      signal: status === 'firing' ? 'error' : 'recovered',
      sha: labels?.git_sha,
      environment: labels?.environment,
      event: labels?.counter_event,
    }
  })
}
function datadog({ id, transition, timestamp, git_sha, environment, event }) {
  requireField(typeof transition === 'string' && Object.hasOwn(transitions, transition))
  return [
    {
      identity: [decimal(id), transition],
      time: Number(decimal(timestamp)),
      signal: transitions[transition],
      sha: git_sha,
      environment,
      event,
    },
  ]
}

function attribute(item, key) {
  const attrs = item?.attributes
  if (Array.isArray(attrs)) return attrs.find((a) => a?.key === key)?.value
}
function otelIdentity(item, logs, nanos) {
  if (logs) {
    const uid = attribute(item, 'log.record.uid')?.stringValue
    if (typeof uid === 'string' && uid.length && uid.length <= 128) return ['uid', uid]
  }
  const trace = hex(item.traceId, 32)
  const span = hex(item.spanId, 16)
  requireField(!/^0+$/.test(trace) && !/^0+$/.test(span))
  return logs ? ['log', trace, span, nanos] : ['span', trace, span]
}
function opentelemetry(payload) {
  const logs = 'resourceLogs' in payload
  requireField(logs !== 'resourceSpans' in payload)
  const resources = logs ? payload.resourceLogs : payload.resourceSpans
  requireField(Array.isArray(resources))
  const rows = []
  let count = 0
  for (const group of resources) {
    const scopes = logs ? group.scopeLogs : group.scopeSpans
    requireField(Array.isArray(scopes))
    const sha = attribute(group.resource, 'vcs.ref.head.revision')?.stringValue
    const environment = attribute(group.resource, 'deployment.environment.name')?.stringValue
    for (const scope of scopes) {
      const entries = logs ? scope.logRecords : scope.spans
      requireField(Array.isArray(entries))
      count += entries.length
      limit(count)
      for (const item of entries) {
        if (logs) {
          const severity = item.severityNumber ?? 0
          requireField(Number.isInteger(severity) && severity >= 0 && severity <= 24)
          if (severity < 17) continue
        } else {
          const status = item.status?.code ?? 0
          requireField([0, 1, 2].includes(status))
          if (status !== 2) continue
        }
        const nanos = decimal(
          logs ? (item.timeUnixNano ?? item.observedTimeUnixNano) : item.startTimeUnixNano,
        )
        const http = attribute(item, 'http.response.status_code')?.intValue
        rows.push({
          identity: otelIdentity(item, logs, nanos),
          time: Number(nanos.slice(0, -6)),
          signal: 'error',
          sha: attribute(item, 'vcs.ref.head.revision')?.stringValue ?? sha,
          environment,
          httpStatus:
            (typeof http === 'string' || Number.isInteger(http)) && /^[1-5]\d\d$/.test(http)
              ? Number(http)
              : null,
          event: attribute(item, 'counter.event')?.stringValue,
        })
      }
    }
  }
  return rows
}

const parse = { opentelemetry, sentry, grafana, datadog }
export function projectIncidents(source, payload, { deploys, bindings }, now = Date.now()) {
  requireField(
    incidentSources.includes(source) && payload && typeof payload === 'object' && !Array.isArray(payload),
  )
  return parse[source](payload).map(({ identity, signal, time, environment, sha, event, httpStatus }) => {
    requireField(Number.isSafeInteger(time) && time > now - retentionMs && time <= now + 300000)
    const deploy = typeof sha === 'string' ? sha.toLowerCase() : null
    const hypotheses =
      typeof event === 'string'
        ? bindings
            .filter((b) => b.events.includes(event))
            .slice(0, 5)
            .map(({ ruleId, ruleRevision }) => ({ ruleId, ruleRevision }))
        : []
    return {
      identity,
      record: {
        format: 'counter/incident/1',
        source,
        signal,
        observedAt: new Date(time).toISOString(),
        environment: environments.includes(environment) ? environment : null,
        httpStatus: httpStatus ?? null,
        deploy: deploys.includes(deploy) ? deploy : null,
        hypotheses,
      },
    }
  })
}

export function previewIncidents(source, payload, context) {
  return projectIncidents(source, payload, context).map(({ record }) => record)
}
