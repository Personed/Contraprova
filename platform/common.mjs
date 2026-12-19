import {
  randomBytes,
  createHash,
  timingSafeEqual,
  scrypt,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto'
import { promisify } from 'node:util'
export const id = () => randomBytes(12).toString('hex')
export const token = () => randomBytes(32).toString('base64url')
export const hash = (x) => createHash('sha256').update(x).digest('hex')
export const equal = (a, b) => Boolean(a && b) && timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)))
export const now = () => new Date().toISOString()
export class Problem extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
export const requireThat = (cond, msg, status = 400) => {
  if (!cond) throw new Problem(status, msg)
}
export const str = (v, len = 100, min = 1) => {
  requireThat(
    typeof v === 'string' && v.trim().length >= min && v.length <= len && !v.includes('\0'),
    'Texto inválido. Limite de ' + len + ' caracteres.',
  )
  return v.trim()
}
export const line = (v, len = 100, min = 1) => {
  const s = str(v, len, min)
  requireThat(!/[\u0000-\u001f\u007f]/.test(s), 'Use apenas uma linha.')
  return s
}
export const choice = (v, values) => {
  requireThat(values.includes(v), 'Opção inválida.')
  return v
}
export function integer(v, min = -1e12, max = 1e12) {
  requireThat(Number.isSafeInteger(v) && v >= min && v <= max, 'Valor numérico fora do intervalo.')
  return v
}
export const object = (v, limit = 5000) => {
  requireThat(
    v && typeof v === 'object' && !Array.isArray(v) && Buffer.byteLength(JSON.stringify(v)) <= limit,
    'Use um objeto JSON de até ' + limit + ' bytes.',
  )
  return v
}
const derive = promisify(scrypt)
export async function passphrase(pass, salt = token()) {
  requireThat(
    typeof pass === 'string' && pass.length >= 12 && pass.length <= 160,
    'Use uma senha de 12 a 160 caracteres.',
  )
  const value = await derive(pass, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })
  return { salt, digest: value.toString('hex') }
}
export function encrypt(key, context, secret) {
  requireThat(/^[\da-f]{64}$/i.test(key || ''), 'Configure ENCRYPTION_KEY com 64 dígitos hexadecimais.', 503)
  const iv = randomBytes(12)
  const enc = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv)
  enc.setAAD(Buffer.from(context))
  return Buffer.concat([iv, enc.update(secret, 'utf8'), enc.final(), enc.getAuthTag()]).toString('base64')
}
export function decrypt(key, context, value) {
  try {
    const bytes = Buffer.from(value, 'base64')
    const dec = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), bytes.subarray(0, 12))
    dec.setAAD(Buffer.from(context))
    dec.setAuthTag(bytes.subarray(-16))
    return Buffer.concat([dec.update(bytes.subarray(12, -16)), dec.final()]).toString('utf8')
  } catch {
    throw new Problem(503, 'Não foi possível abrir a chave deste projeto. Verifique ENCRYPTION_KEY.')
  }
}
export const plans = {
  free: { name: 'Free', projects: 1, runs: 30, members: 1, brl: 0 },
  developer: { name: 'Developer', projects: 5, runs: 500, members: 1, brl: 2990 },
  pro: { name: 'Pro', projects: 20, runs: 2000, members: 1, brl: 7990 },
  team: { name: 'Team', projects: 50, runs: 5000, members: 10, brl: 19990 },
}
export async function log(db, w, actor, event, target = '') {
  const row = { id: id(), actor, event, target, at: now() }
  await db.put('activity', w, row.id, row)
}
export function may(ctx, role = 'editor') {
  const levels = ['viewer', 'editor', 'owner']
  requireThat(levels.indexOf(ctx.role) >= levels.indexOf(role), 'Permissão insuficiente.', 403)
}
export async function charge(db, ws) {
  const month = now().slice(0, 7)
  const usage = (await db.get('usage', ws.id, month)) || { month, count: 0 }
  requireThat(usage.count < plans[ws.plan].runs, 'Limite mensal de análises atingido.', 429)
  await db.put('usage', ws.id, month, { month, count: usage.count + 1 })
}
export async function context(db, auth, workspace) {
  const session = await db.get('session', '', hash(auth || ''))
  requireThat(session && session.until > Date.now(), 'Entre para continuar.', 401)
  const user = await db.get('identity', '', session.uid)
  requireThat(user && user.version === session.version, 'Sessão encerrada.', 401)
  const w = workspace || session.home
  const member = await db.get('member', w, session.uid)
  requireThat(member, 'Você não tem acesso a este espaço.', 403)
  const ws = await db.get('space', '', w)
  requireThat(
    member.role === 'owner' || plans[ws.plan].members > 1,
    'O plano atual suspendeu o acesso de membros.',
    403,
  )
  return { ws, role: member.role, user: member.uid, actor: member.name }
}
export async function project(db, ctx, p) {
  const row = await db.get('project', ctx.ws.id, p)
  requireThat(row, 'Projeto não encontrado.', 404)
  return row
}
export function cleanProject(p) {
  const { aiSecret, workerHash, readerHash, proof, ...rest } = p
  return { ...rest, hasKey: !!aiSecret, runner: !!workerHash, mcp: !!readerHash }
}
export const redact = (s) =>
  s
    .replace(/(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}/gi, '[oculto]')
    .replace(/((?:passw(?:or)?d|[a-z0-9_]*(?:token|secret|api.?key))\s*[:=]\s*).{4,}/gi, '$1[oculto]')
export async function remote(fetcher, url, init, timeout = 14000) {
  try {
    return await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeout) })
  } catch {
    throw new Problem(502, 'O serviço externo não respondeu a tempo.')
  }
}
