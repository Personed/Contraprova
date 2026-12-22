import { open } from 'node:fs/promises'
import { code } from './matrix.mjs'
import { checkOrders, checkRollbacks } from './sequences.mjs'
import { inspectionFormat, inspectReport, isCommit, isId, reference } from './inspection.mjs'

const messages = {
  usage: 'Use inspect com uma referência ou --offline arquivo.json. Acrescente --json para automação.',
  invalid_report: 'Relatório local inválido, inacessível ou maior que 1 MiB.',
  invalid_ref: 'Use o ID da execução, o link da revisão na origem configurada, pr:N, case:ID ou sha:SHA.',
  invalid_url: 'Defina CP_URL com a origem HTTPS do Counter. HTTP só é aceito no loopback.',
  unauthorized: 'Token ausente, inválido, revogado ou expirado. Confira CP_INSPECT_TOKEN.',
  forbidden: 'Acesso negado ao projeto.',
  not_found: 'Referência não encontrada neste projeto.',
  conflict: 'Referência ambígua ou sem resultado atual. Use o ID da execução.',
  unavailable: 'Não foi possível consultar o Counter. Confira a conexão e tente novamente.',
  invalid_response: 'A resposta não corresponde à revisão solicitada.',
}

export class InspectionError extends Error {
  constructor(code) {
    super(messages[code])
    this.code = code
  }
}
const fail = (code) => {
  throw new InspectionError(code)
}
export const safeError = (error) =>
  error instanceof InspectionError ? error : new InspectionError('invalid_response')

const limit = 1024 * 1024
export async function offline(file) {
  // Nenhuma leitura de configuração remota, cache ou importação de código do projeto.
  try {
    const input = await open(file, 'r')
    try {
      const stat = await input.stat()
      if (!stat.isFile() || stat.size > limit) fail('invalid_report')
      return inspectReport(JSON.parse(await input.readFile('utf8')))
    } finally {
      await input.close()
    }
  } catch {
    fail('invalid_report')
  }
}

export function counterOrigin(value) {
  try {
    const url = new URL(value)
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (
      (url.protocol === 'https:' || (url.protocol === 'http:' && local)) &&
      (value === url.origin || value === url.origin + '/')
    )
      return url.origin
  } catch {}
  fail('invalid_url')
}

function parseRef(value, origin) {
  const direct = reference(value)
  if (direct) return { ...direct, query: value }
  const prefix = origin + '/#execucoes/'
  if (value?.startsWith(prefix)) {
    const [project, id, ...extra] = value.slice(prefix.length).split('/')
    if (isId(project) && isId(id) && !extra.length) return { kind: 'run', id, project, query: id }
  }
  fail('invalid_ref')
}

async function responseBody(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) fail('invalid_response')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (/cp[mr]?_[A-Za-z0-9_-]{43}/.test(text) || /\\u00(?:0.|1.|7f)/i.test(text)) fail('invalid_response')
  return JSON.parse(text)
}

function verifyResult(result, ref) {
  const rev = result?.revision
  if (
    result?.format !== inspectionFormat ||
    !isId(rev?.project) ||
    !isId(rev.run) ||
    !['recorded', 'current', 'stale'].includes(result.freshness) ||
    !['worker', 'upload'].includes(result.source) ||
    result.reviewPath !== '/#execucoes/' + rev.project + '/' + rev.run ||
    (ref.project && rev.project !== ref.project) ||
    (ref.kind === 'run' && rev.run !== ref.id) ||
    (ref.kind === 'case' && rev.case !== ref.id) ||
    (ref.kind === 'pr' && rev.pr !== ref.id) ||
    !Array.isArray(result.commits) ||
    !result.commits.every(isCommit) ||
    (ref.kind === 'sha' && !result.commits.includes(ref.id)) ||
    !Array.isArray(result.matrix?.rows) ||
    result.matrix.rows.length !== result.matrix.count ||
    !Array.isArray(result.sequences) ||
    !Array.isArray(result.plans)
  )
    fail('invalid_response')
  return result
}

export async function online(value, env) {
  const origin = counterOrigin(env.CP_URL)
  const ref = parseRef(value, origin)
  const token = env.CP_INSPECT_TOKEN
  if (!/^cpm_[A-Za-z0-9_-]{43}$/.test(token ?? '')) fail('unauthorized')
  let response
  try {
    response = await fetch(origin + '/api/inspect?ref=' + encodeURIComponent(ref.query), {
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
    })
  } catch {
    fail('unavailable')
  }
  if (!response.ok) {
    await response.body?.cancel()
    fail(
      { 400: 'invalid_ref', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict' }[
        response.status
      ] ?? 'unavailable',
    )
  }
  try {
    return verifyResult(await responseBody(response), ref)
  } catch {
    fail('invalid_response')
  }
}

export function exitStatus(view) {
  if (view.freshness === 'stale') return 3
  const { matrix, sequences, plans } = view
  const outcomes = [...sequences, ...plans]
  if (
    matrix.status.endsWith('-base') ||
    matrix.rows.some((r) => r.status === 'unknown') ||
    sequences.some((s) => s.steps[0].status !== 'passed') ||
    outcomes.some((p) => p.steps.some((s) => s.status === 'unknown'))
  )
    return 2
  return matrix.status === 'passed' && outcomes.every((p) => p.status === 'passed') ? 0 : 1
}

// A entrada externa fornece somente SHAs, inteiros e letras validados.
// Nem a URL, nem nomes de branches, arquivos ou o código do teste vêm da resposta.
export function reproduction(view) {
  const { commits, type, expected, repeat, sequences, plans, revision } = view
  if (
    type !== 'legacy' ||
    revision?.group ||
    !Number.isSafeInteger(expected) ||
    !Number.isInteger(repeat) ||
    repeat < 1 ||
    repeat > 5 ||
    commits.length < 2 ||
    commits.length > 6 ||
    !commits.every(isCommit) ||
    view.matrix.count !== 2 ** (commits.length - 1)
  )
    return null
  const args = [
    'node',
    'cli.mjs',
    '--repo',
    '.',
    '--base',
    commits[0],
    '--probe',
    './probe.mjs',
    '--expected=' + expected,
    '--repeat',
    repeat,
  ]
  const orders = sequences.map((s) => s.order)
  if (orders.length) {
    checkOrders(orders, commits.length - 1)
    for (const order of orders) args.push('--order', order)
  }
  if (plans.length) {
    const rollbacks = [...new Set(plans.map((p) => p.rollback))]
    const blocked = plans[0].irreversible ?? undefined
    checkRollbacks(rollbacks, commits.length - 1, blocked)
    // A CLI ensaia o produto cartesiano. Não sugerir uma retirada não medida.
    if (
      plans.length !== orders.length * rollbacks.length ||
      plans.some((p) => (p.irreversible ?? undefined) !== blocked) ||
      orders.some((o) => rollbacks.some((r) => !plans.some((p) => p.order === o && p.rollback === r)))
    )
      return null
    for (const rollback of rollbacks) args.push('--rollback', rollback)
    if (blocked) args.push('--irreversible', blocked)
  }
  return args.concat(commits.slice(1)).join(' ')
}

const labels = {
  offline: 'Offline · validade do Check não confirmada',
  current: 'Composição atual do Check na consulta',
  recorded: 'Medição registrada · sem Check ativo',
  stale: 'Revisão desatualizada · confira o Check atual',
  passed: 'Passou',
  failed: 'Divergiu',
  unknown: 'Sem medição',
  incomplete: 'Incompleto',
  'failed-base': 'A base divergiu',
  'unknown-base': 'Base sem medição',
}
const reading = (value, status) => [value, labels[status]].filter((v) => v != null).join(' · ')

export function comparisonText(view, baseline = false) {
  const { revision, matrix, expected, commits } = view
  const lines = [
    labels[view.freshness],
    revision ? 'Execução ' + revision.run + ' · ' + revision.at : 'Relatório local',
  ]
  if (revision?.pr) lines.push('PR #' + revision.pr)
  if (revision?.group) lines.push('Fila de merge · ' + revision.group)
  if (view.reviewPath) lines.push(view.reviewPath)
  commits.forEach((sha, i) => lines.push((i ? code(1 << (i - 1)) : 'Base') + '  ' + sha))
  lines.push('', 'Matriz · ' + labels[matrix.status] + ' · ' + matrix.passed + '/' + matrix.count)
  const limit = ['performance', 'visual'].includes(view.type)
  const target = (limit ? '≤ ' : '') + reading(expected, 'passed')
  if (expected !== null) lines.push((limit ? 'Limite · ' : 'Esperado · ') + expected)
  for (const r of matrix.rows) {
    const actual = reading(r.value, r.status) + (r.reason ? ' · ' + r.reason : '')
    lines.push(code(r.mask) + '  ' + (baseline ? target : actual) + '  ' + r.evidence)
  }
  if (matrix.minimal.length) lines.push('Mínimos · ' + matrix.minimal.join(', '))
  for (const item of [...view.sequences, ...view.plans]) {
    const best = item.status !== 'passed' && item.recommendation
    lines.push(
      '',
      'Entrega ' +
        item.order +
        (item.rollback ? ' · retirar ' + item.rollback : '') +
        ' · ' +
        labels[item.status] +
        (best ? ' · alternativa ' + best.order + ' / ' + best.rollback : ''),
    )
    for (const s of item.steps) {
      const notes = [
        s.reason,
        s.maskedBy && 'mascarada por ' + s.maskedBy,
        s.reopened && 'falha reaberta',
        s.dependency && 'sensível à ordem',
        s.different && 'difere da matriz',
      ].filter(Boolean)
      const actual = [reading(s.value, s.status), ...notes].join(' · ')
      const predicted = reading(matrix.rows[s.mask].value, s.simulated)
      const prefix = s.letter ? '−' + s.letter + ' · ' : ''
      lines.push(prefix + code(s.mask) + '  ' + (baseline ? predicted : actual) + '  ' + s.evidence)
    }
  }
  return lines.join('\n') + '\n'
}
