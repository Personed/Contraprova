import { parseArgs } from 'node:util'
import { inspectionFormat } from '../lib/inspection.mjs'
import {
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
        options: { json: { type: 'boolean' }, offline: { type: 'string' } },
      })
    } catch {
      throw new InspectionError('usage')
    }
    const { positionals, values } = options
    if (values.offline !== undefined ? positionals.length !== 0 : positionals.length !== 1)
      throw new InspectionError('usage')
    const view =
      values.offline !== undefined ? await offline(values.offline) : await online(positionals[0], process.env)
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
