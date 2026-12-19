import {
  context,
  hash,
  id,
  token,
  passphrase,
  requireThat as check,
  equal,
  line,
  choice,
  log,
  plans,
  may,
  now,
} from './common.mjs'
const day = 86400000
const lookup = (key) => hash(key.toLowerCase())
const validName = (value) => {
  const name = line(value, 40, 3).toLowerCase()
  check(
    /^[a-z0-9][a-z0-9_.-]{2,39}$/.test(name),
    'Use de 3 a 40 letras sem acentos, números, ponto, hífen ou sublinhado.',
  )
  return name
}
async function addMember(db, ws, user, role) {
  check((await db.count('member', ws.id)) < plans[ws.plan].members, 'O plano não tem vagas livres.', 409)
  const row = { uid: user.uid, name: user.name, role, workspace: ws.id, label: ws.name }
  await db.put('member', ws.id, user.uid, row)
  await db.put('access', user.uid, ws.id, row)
  await log(db, ws.id, user.name, 'Entrou na equipe', role)
}
async function redeem(db, code, user) {
  const key = hash(line(code, 130, 25)),
    invite = await db.get('invite', '', key)
  check(invite && invite.until > Date.now(), 'Convite inválido ou expirado.', 410)
  const ws = await db.get('space', '', invite.w)
  check(!(await db.get('member', ws.id, user.uid)), 'Conta já vinculada.', 409)
  await addMember(db, ws, user, invite.role)
  await db.remove('invite', '', key)
  return ws.id
}
async function start(db, user) {
  const raw = token(),
    ttl = 7 * day
  await db.clean('session', Date.now() - ttl)
  await db.put('session', '', hash(raw), {
    uid: user.uid,
    home: user.home,
    until: Date.now() + ttl,
    version: user.version,
  })
  return { cookie: raw, body: { workspace: user.home, name: user.name } }
}
export async function authenticate(store, env, action, b, auth) {
  if (action === 'logout') {
    await store.tx((db) => db.remove('session', '', hash(auth)))
    return { cookie: '', body: { ok: true } }
  }
  const name = validName(b.name),
    key = lookup(name)
  if (action === 'signup') {
    const pass = await passphrase(b.password)
    return store.tx(async (db) => {
      const first = !(await db.count('user', ''))
      if (first)
        check(
          env.SETUP_CODE?.length >= 16 && typeof b.code === 'string' && equal(env.SETUP_CODE, b.code),
          'Informe o código de configuração do servidor.',
          403,
        )
      else check(env.OPEN_SIGNUP === '1' || b.invite, 'O cadastro requer convite.', 403)
      check(!(await db.get('user', '', key)), 'Nome indisponível.', 409)
      const user = { uid: id(), name, ...pass, version: 1 }
      const ws = {
        id: id(),
        name: line(b.space || 'Espaço de ' + name, 60),
        plan: first ? choice(env.OWNER_PLAN || 'team', Object.keys(plans)) : 'free',
        owner: user.uid,
        created: now(),
        selfHosted: first,
      }
      user.home = ws.id
      await db.put('user', '', key, user)
      await db.put('identity', '', user.uid, { name, version: 1 })
      await db.put('space', '', ws.id, ws)
      await addMember(db, ws, user, 'owner')
      if (b.invite && !first) user.home = await redeem(db, b.invite, user)
      return start(db, user)
    })
  }
  const existing = await store.tx((db) => db.get('user', '', key))
  const pass = await passphrase(b.password, existing?.salt)
  check(existing && equal(existing.digest, pass.digest), 'Usuário ou senha inválidos.', 401)
  if (action === 'password') {
    const next = await passphrase(b.next)
    return store.tx(async (db) => {
      const ctx = await context(db, auth)
      check(ctx.user === existing.uid, 'Conta diferente da sessão.', 403)
      const user = { ...existing, ...next, version: existing.version + 1 }
      await db.put('user', '', key, user)
      await db.put('identity', '', existing.uid, { name, version: user.version })
      return start(db, user)
    })
  }
  return store.tx((db) => start(db, existing))
}
export async function accountAction(db, ctx, action, b) {
  if (action === 'join') return { workspace: await redeem(db, b.code, { uid: ctx.user, name: ctx.actor }) }
  may(ctx, 'owner')
  const ws = ctx.ws
  if (action === 'invite') {
    check(plans[ws.plan].members > (await db.count('member', ws.id)), 'Sem vagas neste plano.', 409)
    const code = token(),
      role = choice(b.role, ['editor', 'viewer'])
    await db.clean('invite', Date.now() - day)
    await db.put('invite', '', hash(code), { w: ws.id, role, until: Date.now() + day })
    await log(db, ws.id, ctx.actor, 'Criou convite válido por 24 horas', role)
    return { code }
  }
  const member = await db.get('member', ws.id, b.uid)
  check(member && member.role !== 'owner', 'Membro inválido.', 400)
  if (action === 'remove') {
    await db.remove('member', ws.id, member.uid)
    await db.remove('access', member.uid, ws.id)
    await log(db, ws.id, ctx.actor, 'Removeu membro', member.name)
  } else {
    member.role = choice(b.role, ['viewer', 'editor'])
    await db.put('member', ws.id, member.uid, member)
    await db.put('access', member.uid, ws.id, member)
    await log(db, ws.id, ctx.actor, 'Alterou função de ' + member.name, member.role)
  }
  return { ok: true }
}
