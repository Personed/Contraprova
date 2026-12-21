import { hash, token, may, log } from './common.mjs'
import { approved } from './projects.mjs'
import { contractOf } from './evidence.mjs'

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
export function publicRule(rule) {
  const { id, name, input, expected, description, unit, contract } = rule
  return {
    id,
    name,
    input,
    expected,
    description,
    unit,
    ...(contract && { contract }),
    ruleRevision: contractOf(rule),
  }
}
export async function readerView(db, key) {
  const digest = hash(key),
    binding = await db.get('reader', '', digest)
  if (!binding) return null
  const p = await db.tokenProject(binding)
  if (!p || p.w !== binding.w || p.id !== binding.p || p.readerHash !== digest) return null
  const rules = await approved(db, p)
  const { items: open, total } = await db.page('open', p.id, 30)
  return {
    project: p.name,
    rules: rules.map(publicRule),
    ...(total > open.length && { regressionsTotal: total, regressionsTruncated: true }),
    regressions: open.map(({ id, title, ruleId, last, minimal, pending, lastRun }) => ({
      ...(lastRun && { reviewPath: '/#execucoes/' + p.id + '/' + lastRun }),
      id,
      title,
      ruleId,
      last,
      minimal,
      pending,
    })),
  }
}
