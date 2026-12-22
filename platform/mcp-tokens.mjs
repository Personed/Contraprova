import { stopRepairs } from './repairs.mjs'
import { choice, hash, id, integer, line, log, may, requireThat as check, token } from './common.mjs'

const scope = (p) => p.w + '/' + p.id
const visible = ({ id, agent, access, issuedAt, expiresAt }) => ({ id, agent, access, issuedAt, expiresAt })

export async function projectTokens(db, p) {
  const tokens = await db.list('mcpAgent', scope(p), 100)
  return tokens.map(visible)
}

// Uma identidade por agente e projeto. Trocar o segredo mantém o agente e o escopo.
export async function manageToken(db, ctx, p, b) {
  may(ctx, 'owner')
  check(db.brain, 'Tokens de agente exigem PostgreSQL e pgvector.', 409)
  const action = choice(b.action, ['create', 'rotate', 'revoke'])
  const agent = line(b.agent, 64)
  check(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(agent) && !/^cp[mrv]?_/i.test(agent),
    'Identificador de agente inválido.',
  )
  const current = await db.get('mcpAgent', scope(p), agent)
  if (action === 'create') {
    check(!current, 'Agente já cadastrado. Troque ou revogue o token.', 409)
    check((await db.count('mcpAgent', scope(p))) < 100, 'Limite de 100 agentes por projeto.', 409)
    choice(b.access, ['read', 'coordinate', 'handoff'])
  } else {
    check(current && current.id === b.id, 'Credencial desatualizada. Atualize o painel.', 409)
    check(b.access === undefined, 'Para mudar o acesso, revogue e emita outro token.')
    if (current.access === 'handoff') await stopRepairs(db, p, ctx.actor, current.id)
    await db.remove('mcpBearer', '', current.digest)
  }
  if (action === 'revoke') {
    await db.remove('mcpAgent', scope(p), agent)
    await log(db, p.w, ctx.actor, 'Revogou token MCP', p.id + '/' + agent)
    return { revoked: true }
  }
  const days = integer(b.days === undefined ? 30 : b.days, 1, 365)
  const secret = 'cpm_' + token()
  const clock = await db.clock()
  const record = {
    id: id(),
    agent,
    access: current?.access ?? b.access,
    digest: hash(secret),
    issuedAt: clock.toISOString(),
    expiresAt: new Date(clock.getTime() + days * 86400000).toISOString(),
  }
  await db.put('mcpAgent', scope(p), agent, record)
  await db.put('mcpBearer', '', record.digest, { w: p.w, p: p.id, agent, id: record.id })
  await log(
    db,
    p.w,
    ctx.actor,
    action === 'create' ? 'Emitiu token MCP' : 'Trocou token MCP',
    [p.id, agent, record.access].join('/'),
  )
  return { ...visible(record), key: secret }
}

// Executado após adquirir o bloqueio da transação que também atende à ferramenta.
export async function authorizeAgent(db, key) {
  if (!db.brain) return null
  const digest = hash(key)
  const binding = await db.get('mcpBearer', '', digest)
  if (!binding) return null
  const project = await db.tokenProject(binding)
  if (project?.w !== binding.w || project?.id !== binding.p) return null
  const record = await db.get('mcpAgent', scope(project), binding.agent)
  if (
    !record ||
    record.id !== binding.id ||
    record.digest !== digest ||
    record.agent !== binding.agent ||
    !['read', 'coordinate', 'handoff'].includes(record.access) ||
    !(Date.parse(record.expiresAt) > (await db.clock()).getTime())
  )
    return null
  return {
    workspaceId: project.w,
    projectId: project.id,
    agent: record.agent,
    role: { coordinate: 'coordinator', read: 'reader', handoff: 'handoff' }[record.access],
  }
}
