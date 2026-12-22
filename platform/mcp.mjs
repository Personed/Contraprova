import { dispatch } from '../lib/agent.mjs'
import { id, Problem, requireThat as check } from './common.mjs'
import { authorizeAgent } from './mcp-tokens.mjs'
import { readerView } from './reader.mjs'
import { repairAccess, submitRepair } from './repairs.mjs'
import { tools } from './mcp-tools.mjs'

function rpc(id, result) {
  return { jsonrpc: '2.0', id, result }
}
function invalid(id) {
  return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Ferramenta ou parâmetros não permitidos.' } }
}
function output(id, data, isError = false) {
  return rpc(id, {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
    isError,
  })
}
function allowedFields(obj, fields) {
  return (
    !!obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    Object.keys(obj).every((k) => fields.includes(k))
  )
}

async function accessEvent(db, identity, operation, outcome) {
  const event = {
    id: id(),
    agent: identity.agent,
    role: identity.role,
    operation,
    outcome,
    at: (await db.clock()).toISOString(),
  }
  await db.put('mcpAudit', identity.workspaceId + '/' + identity.projectId, event.id, event)
}

// Toda a autorização e o comando passam pelo mesmo cliente. A resposta só sai após COMMIT.
export async function projectRequest(store, key, msg, examples, encryptionKey) {
  let identity,
    operation = 'unknown'
  try {
    return await store.tx(async (db) => {
      if (key.startsWith('cpr_')) {
        const view = await readerView(db, key)
        if (!view) return null
        return msg ? dispatch(msg, examples, view) : true
      }
      identity = await authorizeAgent(db, key)
      if (!identity) return null
      if (!msg) return true
      const { id, method, params = {} } = msg
      const receiver = identity.role === 'handoff'
      const repair = receiver && (await repairAccess(db, identity))
      const permitted = tools.filter((tool) =>
        receiver
          ? tool.receiver && (!tool.repair || repair)
          : !tool.receiver && (!tool.write || identity.role === 'coordinator'),
      )
      const tool = method === 'tools/call' && tools.find((t) => t.definition.name === params?.name)
      const base = ['initialize', 'ping', 'prompts/list', 'prompts/get', 'tools/list']
      if (receiver) base.push('resources/list', 'resources/read', 'resources/templates/list')
      operation = tool ? tool.definition.name : base.includes(method) ? method : 'unknown'
      const valid =
        allowedFields(msg, ['jsonrpc', 'method', 'id', 'params']) &&
        (method === 'initialize'
          ? allowedFields(params, ['protocolVersion', 'capabilities', 'clientInfo', '_meta'])
          : method === 'tools/call' || method === 'prompts/get'
            ? allowedFields(params, ['name', 'arguments', '_meta'])
            : receiver && method === 'resources/read'
              ? allowedFields(params, ['uri', '_meta']) && typeof params.uri === 'string'
              : allowedFields(params, ['_meta', 'cursor']))
      if (!valid || (method === 'tools/call' && !permitted.includes(tool))) {
        await accessEvent(db, identity, operation, 'denied')
        return invalid(id)
      }
      if (receiver && base.includes(method) && method.startsWith('resources/')) {
        const brain = await db.brain(identity)
        let result
        if (method === 'resources/list') result = { resources: await brain.listCases() }
        else if (method === 'resources/templates/list') result = { resourceTemplates: [] }
        else {
          const data = await brain.readCase(params.uri)
          if (!data) {
            await accessEvent(db, identity, method, 'denied')
            return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Recurso indisponível.' } }
          }
          result = {
            contents: [{ uri: params.uri, mimeType: 'application/json', text: JSON.stringify(data) }],
          }
        }
        await accessEvent(db, identity, method, 'ok')
        return rpc(id, result)
      }
      if (!tool) {
        const response =
          method === 'tools/list'
            ? rpc(id, { tools: permitted.map((t) => t.definition) })
            : dispatch(msg, examples)
        if (receiver && method === 'initialize') response.result.capabilities.resources = {}
        await accessEvent(db, identity, operation, response.error ? 'denied' : 'ok')
        return response
      }
      const args = params.arguments === undefined ? {} : params.arguments
      const schema = tool.definition.inputSchema
      check(
        allowedFields(args, Object.keys(schema.properties)) &&
          schema.required.every((field) => Object.hasOwn(args, field)),
        'Parâmetros inválidos.',
      )
      // Nem o recibo de idempotência pode guardar credenciais coladas por engano.
      JSON.stringify(args, (_, value) => {
        if (typeof value === 'string')
          check(
            value.isWellFormed() && !value.includes('\0') && !/cp[mrv]?_[A-Za-z0-9_-]{43}/.test(value),
            'Texto inválido ou contém credencial.',
          )
        return value
      })
      const brain = await db.brain(identity)
      if (tool.repair) brain.proposeFix = (input) => submitRepair(db, brain, repair, input, encryptionKey)
      const result = await tool.execute(brain, args)
      // As mutações têm confirmação e auditoria idempotentes no domínio do Brain.
      if (!tool.write) await accessEvent(db, identity, operation, 'ok')
      return output(id, result)
    })
  } catch (error) {
    if (identity && error instanceof Problem) {
      // A transação já foi desfeita. O log não contém argumentos, cabeçalhos nem texto do erro.
      console.warn('MCP', identity.workspaceId, identity.projectId, identity.agent, operation, error.status)
      return output(msg.id, { status: error.status, message: error.message }, true)
    }
    throw error
  }
}
