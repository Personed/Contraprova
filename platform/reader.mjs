import { hash, token, may, log } from './common.mjs'
import { approved } from './projects.mjs'

export async function readerKey(db, ctx, p, revoke) {
  may(ctx, 'owner')
  if (p.readerHash) await db.remove('reader', '', p.readerHash)
  const key = revoke ? null : 'cpr_' + token()
  if (revoke) delete p.readerHash
  else {
    p.readerHash = hash(key)
    await db.put('reader', '', p.readerHash, { p: p.id, w: p.w })
  }
  await db.put('project', p.w, p.id, p)
  await log(db, p.w, ctx.actor, revoke ? 'Revogou acesso MCP' : 'Criou chave MCP de leitura', p.name)
  return { key }
}
export async function readerView(db, key) {
  const digest = hash(key),
    binding = await db.get('reader', '', digest)
  if (!binding) return null
  const p = await db.get('project', binding.w, binding.p)
  if (!p || p.w !== binding.w || p.id !== binding.p || p.readerHash !== digest) return null
  const rules = await approved(db, p)
  const open = await db.list('open', p.id, 30)
  return {
    project: p.name,
    rules: rules.map(({ id, name, input, expected, description, unit }) => ({
      id,
      name,
      input,
      expected,
      description,
      unit,
    })),
    regressions: open.map(({ id, title, ruleId, last, minimal }) => ({ id, title, ruleId, last, minimal })),
  }
}
