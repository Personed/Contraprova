import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Permite medir uma segunda revisão em um checkout local, com os mesmos dados.
const root = process.argv[2] || resolve(import.meta.dirname, '..')
const { selectGroup } = await import(pathToFileURL(resolve(root, 'platform/selection.mjs')))
// Oito PRs e 100 arquivos por PR. Os nove imports de cada arquivo formam ciclos.
const files = Array.from({ length: 500 }, (_, i) => ({
  path: 'src/item' + i + '.js',
  facts: [
    ['emit', 'topic.' + i, 1],
    ...Array.from({ length: 9 }, (_, j) => ['import', './item' + ((i + j + 1) % 500) + '.js', j + 2]),
  ],
}))
const sha = (i) => i.toString(16).padStart(40, '0')
const repo = { id: 'counter-test', w: 'lab', parallel: true, github: { repoId: 1 } }
const prs = Array.from({ length: 8 }, (_, i) => ({ pr: i + 1, sha: sha(i + 1) }))
const changes = (n) =>
  Array.from({ length: 100 }, (_, i) => ({ filename: files[(n * 57 + i) % files.length].path }))
const store = {
  tx: async (read) => read({ list: async () => [], get: async (_, __, sha) => ({ sha, files }) }),
}
let reference
const times = []
for (let round = 0; round < 6; round++) {
  const start = performance.now()
  const result = await selectGroup(store, repo, sha(0), prs[0], prs.slice(1), changes(1), changes)
  const ms = performance.now() - start
  if (!round) reference = result
  else {
    assert.deepEqual(result, reference)
    times.push(ms)
  }
}
console.log(
  JSON.stringify({
    selected: [prs[0].pr, ...reference.selected],
    digest: createHash('sha256').update(JSON.stringify(reference)).digest('hex'),
    ms: times.map(Math.round),
    medianMs: Math.round(times.toSorted((a, b) => a - b)[2]),
  }),
)
