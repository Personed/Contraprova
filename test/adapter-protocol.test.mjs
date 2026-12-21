import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reference } from '../adapters/kit.mjs'
import { protocolCases, checkReply } from '../adapters/protocol-cases.mjs'

const adapter = fileURLToPath(new URL('../adapters/adapter.mjs', import.meta.url))
const { ruleRevision } = reference

test('#43 · entradas externas do kit de referência em Node.js', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'counter-protocol-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'unit-price.txt'), '600\n')
  for (const [name, input, expected] of protocolCases(ruleRevision)) {
    await t.test(name, () => {
      const reply = spawnSync(process.execPath, [adapter], {
        cwd,
        input,
        encoding: 'utf8',
        timeout: 5000,
        env: { COUNTER_REPETITION: '0' },
      })
      checkReply(reply, ruleRevision, expected, name)
    })
  }
})
