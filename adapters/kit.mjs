import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { analyze } from '../lib/matrix.mjs'
import { revisionContent } from '../lib/measurement.mjs'
import { git } from '../lib/runner.mjs'
import { measureJob } from '../worker.mjs'
import { isolation, runtimes, measurementArgs } from './runtimes.mjs'
import { protocolCases, checkReply } from './protocol-cases.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const cache = join(root, '.build')
const crate = 'json-0.12.4.crate'
const checksum = '078e285eafdfb6c4b434e0d31e8cfcb5115b651496faca5749b88fafd4f23bfd'
const digest = (data) => createHash('sha256').update(data).digest('hex')
const docker = (args) =>
  execFileSync('docker', args, {
    timeout: 150000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

// Somente esta etapa tem acesso à rede. O teste nunca baixa uma imagem implicitamente.
export async function prepare() {
  mkdirSync(cache, { recursive: true })
  for (const { image } of Object.values(runtimes)) {
    docker(['pull', image])
    console.log('Imagem verificada', image)
  }
  const response = await fetch('https://static.crates.io/crates/json/' + crate, {
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw Error('Falha ao obter a dependência Rust.')
  const archive = Buffer.from(await response.arrayBuffer())
  assert.equal(digest(archive), checksum, 'Checksum Rust divergente')
  writeFileSync(join(cache, crate), archive)
}

const compilers = {
  go: 'CGO_ENABLED=0 GOENV=off GOPROXY=off GOTOOLCHAIN=local GOCACHE=/tmp/cache go build -trimpath -o /tmp/app',
  rust: 'tar xzf /src/.build/json-0.12.4.crate -C /tmp && rustc --crate-name json --crate-type rlib /tmp/json-0.12.4/src/lib.rs -o /tmp/libjson.rlib && rustc --edition=2021 --extern json=/tmp/libjson.rlib -o /tmp/app',
}
function compile(name, invalid = false) {
  const target = runtimes[name]
  const ext = name === 'go' ? 'go' : 'rs'
  const source = invalid ? 'echo invalid > /tmp/broken.' + ext + '; ' : ''
  const path = invalid ? '/tmp/broken.' + ext : '/src/adapter.' + ext
  try {
    return docker([
      ...isolation,
      '--memory',
      '1g',
      '--cpus',
      '2',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,size=512m',
      '--mount',
      'type=bind,src=' + root + ',dst=/src,readonly',
      '-w',
      '/tmp',
      target.image,
      'timeout',
      '120',
      'sh',
      '-c',
      source + compilers[name] + ' ' + path + ' && cat /tmp/app',
    ])
  } catch (error) {
    // Distinguir compilação de falha do próprio Docker, sem propagar o código-fonte.
    const rejected =
      error.status === 1 && error.stderr?.includes((invalid ? 'broken' : 'adapter') + '.' + ext)
    throw Object.assign(
      Error(name + (rejected ? ' • falha de compilação' : ' • confira imagem, Docker e recursos')),
      { code: rejected ? 'compile_error' : 'build_error' },
    )
  }
}
export function build() {
  assert.equal(digest(readFileSync(join(cache, crate))), checksum, 'Checksum Rust divergente')
  for (const name of Object.keys(compilers)) {
    const file = join(root, runtimes[name].file)
    rmSync(file, { force: true })
    const binary = compile(name)
    assert.ok(binary.length > 0)
    writeFileSync(file, binary, { mode: 0o755, flag: 'wx' })
  }
}

export const corpus = [
  ['válido', '600', 1200, 'passed'],
  ['regressão', '800', 1600, 'failed'],
  ['instável', '600\n601', 'unstable', 'incomplete'],
  ['inválido', 'x', 'invalid_output', 'incomplete'],
]
export const reference = {
  name: 'Total',
  unit: 'centavos',
  input: { quantity: 2 },
  expected: 1200,
  contract: { version: 2, type: 'integer' },
}
reference.ruleRevision = digest(revisionContent(reference))

// O worker serializa a entrada com JSON.stringify. Entregar os bytes originais
// ao adaptador permite verificar mensagens truncadas e representações como 2e0.
function checkProtocol(cwd) {
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'unit-price.txt'), '600\n')
  const cases = protocolCases(reference.ruleRevision)
  for (const [name, runtime] of Object.entries(runtimes)) {
    const args = measurementArgs(runtime, cwd, join(root, runtime.file), 0)
    for (const [label, input, expected] of cases) {
      const reply = spawnSync('docker', args, {
        cwd,
        input,
        encoding: 'utf8',
        timeout: 25000,
        maxBuffer: 65536,
      })
      checkReply(reply, reference.ruleRevision, expected, name + ' • ' + label)
    }
    console.log('Protocolo v2', name, cases.length, 'casos aprovados')
  }
}

export function conformance() {
  for (const name of Object.keys(compilers))
    assert.throws(() => compile(name, true), { code: 'compile_error' })
  const repo = mkdtempSync(join(tmpdir(), 'counter-conformance-'))
  try {
    checkProtocol(join(repo, 'protocol'))
    git(repo, 'init', '-q')
    const commit = (price) => {
      writeFileSync(join(repo, 'unit-price.txt'), price + '\n')
      git(repo, 'add', 'unit-price.txt')
      git(repo, 'commit', '--allow-empty', '-qm', 'Amostra sintética')
      return git(repo, 'rev-parse', 'HEAD')
    }
    const base = commit('600')
    for (const [label, price, expected, status] of corpus) {
      git(repo, 'checkout', '-q', '--detach', base)
      const job = { base, heads: [{ sha: commit(price) }], rules: [reference] }
      const candidate = typeof expected === 'number' ? { value: expected } : { value: null, error: expected }
      for (const [name, { file }] of Object.entries(runtimes)) {
        const [matrix] = measureJob(job, {
          CP_REPO: repo,
          CP_REPEAT: '2',
          CP_RUNTIME: name,
          CP_ADAPTER: join(root, file),
        })
        assert.equal(matrix.ruleRevision, reference.ruleRevision)
        assert.deepEqual(
          matrix.rows,
          [
            { mask: 0, value: 1200 },
            { mask: 1, ...candidate },
          ],
          name + ' • ' + label,
        )
        assert.equal(analyze(matrix).status, status)
        console.log('Conformidade', name, label, status, expected)
      }
    }
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const commands = { prepare, build, test: conformance }
  const name = process.argv[2]
  if (!Object.hasOwn(commands, name)) throw Error('Use prepare, build ou test.')
  await commands[name]()
}
