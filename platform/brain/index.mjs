import { choice, line, log, object, requireThat as check } from '../common.mjs'
import { getProjectContext } from './context.mjs'
import { readImpact } from '../impact.mjs'
import { handoffs } from './handoff.mjs'
import { tasks } from './tasks.mjs'
import { linkProof } from './proofs.mjs'
import { memory } from './memory.mjs'
import { reviewMemory } from './review.mjs'
import { reservations } from './locks.mjs'

// Identidade resolvida pelo servidor dentro de store.tx. Nunca vem da carga do comando.
export async function brainFor(db, query, identity) {
  const { workspaceId, projectId, agent, role } = identity
  choice(role, ['reader', 'coordinator', 'reviewer', 'handoff'])
  for (const field of [workspaceId, projectId, agent])
    check(line(field, 100) === field, 'Identidade inválida.')
  const project = await db.get('project', workspaceId, projectId)
  check(project?.id === projectId && project.w === workspaceId, 'Projeto não encontrado.', 404)

  // Todas as consultas deste domínio recebem o mesmo prefixo de parâmetros e o cliente da transação.
  const rows = async (sql, args = []) => (await query(sql, [workspaceId, projectId, ...args])).rows
  const one = async (...args) => (await rows(...args))[0]
  async function command(name, input, allowed, apply, replay) {
    check(
      role === 'coordinator' || (role === 'reviewer' && name === 'complete'),
      'Permissão insuficiente.',
      403,
    )
    object(input, 256000)
    const { key, ...payload } = input
    check(line(key, 128) === key, 'Chave de operação inválida.')
    check(
      Object.keys(payload).every((k) => allowed.includes(k)),
      'Campo desconhecido.',
    )
    const params = [agent, name, key, JSON.stringify(payload)]
    const existing = await one(
      `SELECT result, payload=$6::jsonb AS matches FROM brain_operations
       WHERE workspace_id=$1 AND project_id=$2 AND agent=$3 AND command=$4 AND operation_key=$5`,
      params,
    )
    if (existing) {
      check(existing.matches, 'Chave de operação reutilizada com outros dados.', 409)
      if (replay) await replay(existing.result)
      return existing.result
    }
    const result = await apply(payload)
    if (!result.idle) {
      const target = [
        projectId,
        result.taskId || result.id,
        ...(name === 'transferCase' ? [result.holder] : []),
        result.generation,
        result.version ?? result.revision,
      ]
        .filter((x) => x !== undefined)
        .join('/')
      await log(db, workspaceId, agent, 'brain.' + name, target)
    }
    await rows(
      `INSERT INTO brain_operations(workspace_id,project_id,agent,command,operation_key,payload,result)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [...params, JSON.stringify(result)],
    )
    return result
  }
  const ctx = { db, project, projectId, rows, one, agent, role, command }
  if (role === 'handoff') return handoffs(ctx)
  const brain = {
    ...memory(ctx),
    transferCase: handoffs(ctx).transferCase,
    linkProof: (input) => linkProof(ctx, input),
    ...reservations(ctx),
    ...tasks(ctx),
  }
  return {
    ...brain,
    getProjectContext: async (input) => {
      if (input.memory !== undefined) {
        check(Object.keys(input).length === 1, 'Consulte a memória de revisão separadamente.')
        const result = await reviewMemory(db, project, input.memory)
        return { memory: result, page: { truncated: { memory: result.truncated } } }
      }
      return getProjectContext(
        {
          project,
          rows,
          search: brain.search,
          getTask: brain.getTask,
          getImpact: (query) => readImpact(db, project, query),
        },
        input,
      )
    },
  }
}
