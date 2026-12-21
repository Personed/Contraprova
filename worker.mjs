import { profileTypes } from './lib/profiles.mjs'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { scanBatch, git } from './lib/runner.mjs'
import { revisionContent } from './lib/measurement.mjs'
import { selectRuntime, isolation } from './adapters/runtimes.mjs'
import { ref } from './platform/ref.mjs'
const reuseTrees = (env) => env.CP_REUSE_TREE === '1' && env.CP_MODE !== 'local-trusted'
export function measureJob(job, env, timing = { probeMs: 0 }) {
  const started = performance.now()
  const repo = realpathSync(env.CP_REPO),
    adapter = realpathSync(env.CP_ADAPTER)
  const refs = [ref(job.base), ...job.heads.map((h) => ref(h.sha))]
  const authors = (env.CP_AUTHORS || '')
    .toLowerCase()
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
  if (job.repo && job.repo.toLowerCase() !== env.CP_GITHUB_REPO?.toLowerCase())
    throw Error('Repositório não autorizado neste executor.')
  if (job.heads.some((h) => h.pr && (!authors.includes(h.author?.toLowerCase()) || !job.repo)))
    throw Error('Autor do PR fora de CP_AUTHORS.')
  if (env.CP_FETCH === '1' && job.repo) {
    const remote = git(repo, 'remote', 'get-url', 'origin').toLowerCase()
    if (!trustedOrigin(remote, job.repo)) throw Error('O origin deve apontar para o repositório aprovado.')
    git(repo, 'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', 'origin', ...refs)
  }
  for (const sha of refs)
    if (git(repo, 'rev-parse', '--verify', '--end-of-options', sha + '^{commit}') !== sha)
      throw Error('Commit ausente no clone local.')
  const local = env.CP_MODE === 'local-trusted'
  const { image, command } = selectRuntime(env)
  const adapterId = createHash('sha256')
    .update(readFileSync(adapter))
    .update(local ? 'local-trusted' : image)
    .digest('hex')
  const parents = refs.slice(1).map((sha) => {
    const [, parent, ...others] = git(repo, 'rev-list', '--parents', '-n', '1', sha).split(' ')
    return others.length ? null : parent || null
  })
  const rules = job.rules.map((rule) => {
    const { contract, ruleRevision } = rule
    if (
      (contract !== undefined || ruleRevision !== undefined) &&
      (!contract || createHash('sha256').update(revisionContent(rule)).digest('hex') !== ruleRevision)
    )
      throw Error('Revisão da regra incompatível.')
    const input = JSON.stringify(
      contract ? { version: contract.version, ruleRevision, input: rule.input } : rule.input,
    )
    // O contador pertence a esta regra e à árvore de uma única combinação do lote.
    const repetitions = new Map()
    const measure = (cwd) => {
      const repetition = repetitions.get(cwd) ?? 0
      if (env.CP_RUNTIME) repetitions.set(cwd, repetition + 1)
      const flags = local
        ? [adapter]
        : [
            ...isolation,
            ...(env.CP_RUNTIME ? ['-e', 'COUNTER_REPETITION=' + repetition] : []),
            '--memory',
            '384m',
            '--cpus',
            '1',
            '--tmpfs',
            '/tmp:rw,noexec,nosuid,size=32m',
            '--mount',
            'type=bind,src=' + cwd + ',dst=/workspace,readonly',
            '--mount',
            'type=bind,src=' + adapter + ',dst=' + command.at(-1) + ',readonly',
            '-w',
            '/workspace',
            '-i',
            image,
            'timeout',
            '18',
            ...command,
          ]
      const options = {
        cwd,
        encoding: 'utf8',
        timeout: 25000,
        maxBuffer: 65536,
        stdio: ['pipe', 'pipe', 'pipe'],
        input,
        windowsHide: true,
      }
      if (local)
        options.env = Object.fromEntries(
          ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'WINDIR']
            .filter((k) => process.env[k])
            .map((k) => [k, process.env[k]]),
        )
      const output = execFileSync(local ? process.execPath : 'docker', flags, options)
      return contract ? output : output.trim()
    }
    return { measure, contract, ruleRevision, expected: rule.expected, rule: rule.name, unit: rule.unit }
  })
  const batches = reuseTrees(env) ? [rules] : rules.map((rule) => [rule])
  const reports = batches.flatMap((batch) =>
    scanBatch({
      repo,
      base: job.base,
      branches: refs.slice(1),
      rules: batch,
      timing,
      repeat: Number(env.CP_REPEAT || 2),
      onError: (m, s) => console.error('Medição inconclusiva', m, s),
    }),
  )
  timing.gitMs = Math.round(performance.now() - started - timing.probeMs)
  timing.probeMs = Math.round(timing.probeMs)
  return reports.map((report) => {
    report.branches = job.heads.map(
      (h, i) => String.fromCharCode(65 + i) + ' ' + (h.pr ? 'PR #' + h.pr : h.sha.slice(0, 12)),
    )
    return { ...report, adapter: adapterId, parents }
  })
}
// As medições de Git e Docker são síncronas. A thread principal continua renovando a reserva.
if (!isMainThread && workerData?.measure) {
  const timing = { probeMs: 0 }
  const reports = measureJob(workerData.job, workerData.settings, timing)
  parentPort.postMessage({ reports, timing })
}
async function measureWithLease(job, env, renew) {
  // A thread recebe só as variáveis locais de execução. Não compartilhe CP_KEY com a medição.
  const settings = Object.fromEntries(
    [
      'CP_REPO',
      'CP_ADAPTER',
      'CP_MODE',
      'CP_DOCKER_IMAGE',
      'CP_RUNTIME',
      'CP_AUTHORS',
      'CP_GITHUB_REPO',
      'CP_FETCH',
      'CP_REPEAT',
      'CP_REUSE_TREE',
    ].map((k) => [k, env[k]]),
  )
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CP_')))
  const thread = new Worker(new URL(import.meta.url), {
    env: childEnv,
    workerData: { measure: true, job, settings },
  })
  let timer
  try {
    return await new Promise((resolve, reject) => {
      timer = setInterval(
        () => {
          renew().catch(reject)
        },
        5 * 60 * 1000,
      )
      thread.once('error', reject)
      thread.once('message', resolve)
      thread.once('exit', () => reject(new Error('A medição terminou sem relatório.')))
    })
  } finally {
    clearInterval(timer)
    await thread.terminate()
  }
}
export function inspectWorker(env, project) {
  if (project.protocol !== 1) throw Error('Versão do executor incompatível.')
  if (env.CP_PROJECT && project.project !== env.CP_PROJECT) throw Error('Chave de outro projeto.')
  if (project.repo && project.repo.toLowerCase() !== env.CP_GITHUB_REPO?.toLowerCase())
    throw Error('Confira CP_GITHUB_REPO e a instalação do GitHub App.')
  if (project.repo && !env.CP_AUTHORS?.split(',').some((x) => x.trim()))
    throw Error('Defina CP_AUTHORS antes de aceitar PRs.')
  let repo
  try {
    repo = realpathSync(env.CP_REPO)
    readFileSync(realpathSync(env.CP_ADAPTER))
    git(repo, 'rev-parse', '--git-dir')
  } catch {
    throw Error('Confira o Git, CP_REPO e a leitura de CP_ADAPTER.')
  }
  if (project.repo) {
    let origin
    try {
      origin = git(repo, 'remote', 'get-url', 'origin')
    } catch {}
    if (!trustedOrigin(origin, project.repo)) throw Error('O origin não corresponde ao projeto vinculado.')
  }
  try {
    git(repo, 'rev-parse', '--verify', '--end-of-options', 'refs/heads/' + project.base + '^{commit}')
  } catch {
    try {
      git(
        repo,
        'rev-parse',
        '--verify',
        '--end-of-options',
        'refs/remotes/origin/' + project.base + '^{commit}',
      )
    } catch {
      throw Error('A branch de referência não está no clone. Atualize o clone e confira a base.')
    }
  }
  if (project.sha && env.CP_FETCH !== '1') {
    try {
      const sha = ref(project.sha)
      if (git(repo, 'rev-parse', '--verify', '--end-of-options', sha + '^{commit}') !== sha) throw Error()
    } catch {
      throw Error('O clone está sem a base atual do GitHub. Atualize a referência e repita o diagnóstico.')
    }
  }
  if (!/^[1-5]$/.test(env.CP_REPEAT || '2')) throw Error('Use CP_REPEAT de 1 a 5.')
  const { image } = selectRuntime(env)
  if (env.CP_MODE !== 'local-trusted') {
    try {
      execFileSync('docker', ['image', 'inspect', '--', image], {
        stdio: 'ignore',
        timeout: 10000,
      })
    } catch {
      throw Error('Confira o Docker e baixe previamente a imagem do executor.')
    }
  }
}
function trustedOrigin(url, repo) {
  return ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'].some((prefix) =>
    [prefix + repo, prefix + repo + '.git'].some((expected) => expected.toLowerCase() === url?.toLowerCase()),
  )
}
export async function work(env, once = false, inspect = false) {
  const base = new URL(env.CP_URL)
  if (
    ![base.origin, base.origin + '/'].includes(env.CP_URL) ||
    (base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))
  )
    throw Error('Use a origem HTTPS do Counter sem caminho ou credenciais.')
  if (!env.CP_KEY || !env.CP_ADAPTER || !env.CP_REPO) throw Error('Defina CP_KEY, CP_ADAPTER e CP_REPO.')
  const api = async (method, payload) => {
    // Depois de um ensaio demorado a conexão anterior pode ter expirado no proxy.
    const retries = method === 'claim' ? 0 : 2
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(new URL('/api/runner/' + method, base), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
          headers: {
            authorization: 'Bearer ' + env.CP_KEY,
            'content-type': 'application/json',
            connection: 'close',
          },
          body: JSON.stringify(payload),
        })
        if (!response.ok)
          throw Object.assign(
            new Error(
              'Resposta do servidor ' +
                response.status +
                (method === 'inspect'
                  ? ' · Confira a chave e use Integrações para verificar as permissões e a base no GitHub.'
                  : ''),
            ),
            {
              status: response.status,
            },
          )
        return await response.json()
      } catch (e) {
        if (attempt >= retries || e.status < 500) throw e
        await wait(500 * 2 ** attempt)
      }
    }
  }
  if (inspect || env.CP_PROJECT) {
    const project = await api('inspect', {})
    inspectWorker(env, project)
    if (inspect) {
      console.log('Projeto, protocolo, adaptador e referência conferidos. Nenhum trabalho reservado.')
      return
    }
  }
  do {
    const job = await api('claim', { protocol: 1, contracts: [2], profiles: ['events', ...profileTypes] })
    if (job.incompatible) throw Error('Versão do executor incompatível.')
    if (job.idle) {
      if (once) return
      await wait(8000)
      continue
    }
    const { lease, ...request } = job
    const proof = { id: job.id, lease }
    const reports = [],
      timing = { gitMs: 0, probeMs: 0 }
    try {
      const batches = reuseTrees(env) ? [job.rules] : job.rules.map((rule) => [rule])
      for (const rules of batches) {
        await api('extend', proof)
        const batch = await measureWithLease({ ...request, rules }, env, () => api('extend', proof))
        reports.push(...batch.reports)
        timing.gitMs += batch.timing.gitMs
        timing.probeMs += batch.timing.probeMs
      }
    } catch (error) {
      await api('complete', { ...proof, error: true })
      console.error('Trabalho rejeitado ou não executado.', error.message.split('\n')[0].slice(0, 150))
      if (once) process.exitCode = 2
      continue
    }
    const result = await api('complete', { ...proof, reports, timing })
    console.log(job.id, result.status)
    if (once && result.status !== 'passed') process.exitCode = 1
  } while (!once)
}
if (isMainThread && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await work(process.env, process.argv.includes('--once'), process.argv.includes('--check'))
  } catch (e) {
    console.error('Falha do executor.', e.message, e.cause?.code || '')
    process.exitCode = 2
  }
}
