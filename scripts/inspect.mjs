import { parseArgs } from 'node:util'
import { inspectionFormat } from '../lib/inspection.mjs'
import {
  compareDeliveries,
  changesText,
  comparisonStatus,
  comparisonText,
  exitStatus,
  InspectionError,
  offline,
  online,
  safeError,
} from '../lib/inspect-client.mjs'

export async function inspect(args) {
  const json = args.includes('--json')
  try {
    let options
    try {
      options = parseArgs({
        args,
        allowPositionals: true,
        options: {
          json: { type: 'boolean' },
          offline: { type: 'string', multiple: true },
          against: { type: 'string', multiple: true },
        },
      })
    } catch {
      throw new InspectionError('usage')
    }
    const { positionals, values } = options
    if (
      values.offline
        ? values.offline.length !== 1 || !values.offline[0] || positionals.length !== 0
        : positionals.length !== 1
    )
      throw new InspectionError('usage')
    const current = values.offline?.[0] ?? positionals[0]
    if (values.against) {
      if (values.against.length !== 1 || !values.against[0]) throw new InspectionError('usage')
      const result = await compareDeliveries(values.against[0], current, values.offline ? null : process.env)
      const status = comparisonStatus(result)
      process.stdout.write(json ? JSON.stringify(result) + '\n' : changesText(result))
      process.exitCode = status
      return
    }
    const view = values.offline ? await offline(current) : await online(current, process.env)
    const status = exitStatus(view)
    process.stdout.write(json ? JSON.stringify(view) + '\n' : comparisonText(view))
    process.exitCode = status
  } catch (error) {
    const { code, message } = safeError(error)
    if (json) console.log(JSON.stringify({ format: inspectionFormat, error: { code, message } }))
    else console.error(message)
    process.exitCode = 2
  }
}
