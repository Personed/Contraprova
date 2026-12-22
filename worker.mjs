import { verificationGroups } from './lib/coverage.mjs'
import { tmpdir } from 'node:os'
import { profileTypes } from './lib/profiles.mjs'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync, readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import timers from 'node:timers/promises'
import { scanBatch, git, candidateBlob } from './lib/runner.mjs'
import { openArtifacts } from './lib/artifacts.mjs'
import { replayImage, replayTrials } from './lib/replay-postgres.mjs'
import { revisionContent } from './lib/measurement.mjs'
import { selectRuntime, measurementArgs } from './adapters/runtimes.mjs'
import { ref } from './platform/ref.mjs'
const reuseTrees = (env) => env.CP_REUSE_TREE === '1' && env.CP_MODE !== 'local-trusted'
const hash = (value) => createHash('sha256').update(value).digest('hex')

// Fixar a imagem local pelo ID para que uma tag móvel não misture estados.
function execution(env, adapter, pin = false) {
  const local = env.CP_MODE === 'local-trusted'
  const runtime = { ...selectRuntime(env) }
  const repeat = Number(env.CP_REPEAT || 2)
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5) throw Error('Use CP_REPEAT de 1 a 5.')
  const adapterId = createHash('sha256')
    .update(readFileSync(adapter))
    .update(local ? 'local-trusted' : runtime.image)
    .digest('hex')
  if (!pin && env.CP_DISTRIBUTE !== '1' && !env.CP_ARTIFACT_DIR) return { runtime, adapterId, repeat }
  if (!local) {
    const image = execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', '--', runtime.image], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('Imagem local incompatível.')
    runtime.image = image
  }
  const identity = {
    image: local ? 'local-trusted' : runtime.image,
    tool: [git(env.CP_REPO, '--version'), process.version, process.platform, process.arch],
    options: {
      version: 1,
      adapter: adapterId,
      repeat,
      runtime: env.CP_RUNTIME || '',
      reuse: reuseTrees(env),
    },
  }
  const executor = { adapter: adapterId, repeat, runtime: hash(JSON.stringify(identity)) }
  return { runtime, adapterId, repeat, identity, executor }
}
function artifactsFor(job, env, identity) {
  if (!env.CP_ARTIFACT_DIR || !job.project) return
  const project = hash(JSON.stringify([env.CP_URL ?? '', job.project]))
  const directory = resolve(env.CP_ARTIFACT_DIR)
  let parent = directory
  while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
  const rel = relative(realpathSync(env.CP_REPO), realpathSync(parent))
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw Error('Mantenha o diretório de artefatos fora do clone.')
  try {
    const cache = openArtifacts({
      project,
      directory,
      ttlSeconds: env.CP_ARTIFACT_TTL_SECONDS ? Number(env.CP_ARTIFACT_TTL_SECONDS) : undefined,
      maxBytes: env.CP_ARTIFACT_MAX_BYTES ? Number(env.CP_ARTIFACT_MAX_BYTES) : undefined,
    })
    return { identity: { ...identity, project }, cache }
  } catch (error) {
    if (!error.code) throw error
    console.error('Cache local indisponível. A preparação seguirá pelo Git.')
  }
}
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
  const group = job.heads.some((h) => h.members !== undefined)
  if (group) {
    const members = job.heads[0].members
    if (
      !job.repo ||
      job.heads.length !== 1 ||
      !Array.isArray(members) ||
      !members.length ||
      members.some((m) => !m.author || !authors.includes(m.author.toLowerCase()))
    )
      throw Error('Autor do grupo fora de CP_AUTHORS.')
  }
  if (env.CP_FETCH === '1' && job.repo) {
    const remote = git(repo, 'remote', 'get-url', 'origin').toLowerCase()
    if (!trustedOrigin(remote, job.repo)) throw Error('O origin deve apontar para o repositório aprovado.')
    git(repo, 'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', 'origin', ...refs)
  }
  for (const sha of refs)
    if (git(repo, 'rev-parse', '--verify', '--end-of-options', sha + '^{commit}') !== sha)
      throw Error('Commit ausente no clone local.')
  const local = env.CP_MODE === 'local-trusted'
  // A reserva de transferência fixa o número de repetições no orçamento do caso.
  if (job.handoff) env = { ...env, CP_REPEAT: String(job.handoff.repeat) }
  const { runtime, adapterId, repeat, identity, executor } = execution(env, adapter, !!job.verification)
  if (
    job.verification &&
    (local || runtime.image !== job.verification.image || adapterId !== job.verification.adapter)
  )
    throw Error('Ambiente diferente do verificador autorizado.')
  if (job.handoff && job.handoff.adapter !== adapterId)
    throw Error('Adaptador incompatível com a transferência.')
  if (
    job.mask !== undefined &&
    (!executor ||
      executor.runtime !== job.executor?.runtime ||
      adapterId !== job.executor.adapter ||
      repeat !== job.executor.repeat)
  )
    throw Error('Ambiente diferente da reserva do estado.')
  if (identity && env.CP_ARTIFACT_DIR) {
    timing.cacheHits ??= 0
    timing.cacheMisses ??= 0
  }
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
      if (job.verification?.until && Date.now() >= job.verification.until) throw Error('Verificação vencida.')
      const repetition = repetitions.get(cwd) ?? 0
      if (env.CP_RUNTIME) repetitions.set(cwd, repetition + 1)
      const flags = local
        ? [adapter]
        : measurementArgs(runtime, cwd, adapter, env.CP_RUNTIME ? repetition : undefined)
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
  if (group) git(repo, 'merge-base', '--is-ancestor', refs[0], refs[1])
  const artifacts = group ? null : artifactsFor(job, env, identity)
  let reports
  try {
    reports = batches.flatMap((batch) =>
      scanBatch({
        repo,
        base: job.base,
        branches: refs.slice(1),
        exactHead: group,
        rules: batch,
        plan: job.coverage,
        stateMask: job.mask,
        artifacts,
        timing,
        repeat,
        onError: (m, s) => console.error('Medição inconclusiva', m, s),
      }),
    )
  } finally {
    artifacts?.cache.close()
  }
  timing.gitMs = Math.round(performance.now() - started - timing.probeMs)
  timing.probeMs = Math.round(timing.probeMs)
  return reports.map((report, index) => {
    report.branches = job.heads.map(
      (h, i) =>
        String.fromCharCode(65 + i) +
        ' ' +
        (h.pr ? 'PR #' + h.pr : (h.members ? 'Fila ' : '') + h.sha.slice(0, 12)),
    )
    const rule = job.rules[index]
    const part = job.mask !== undefined ? { ruleId: rule.id, contractId: hash(revisionContent(rule)) } : {}
    return { ...report, ...part, adapter: adapterId, parents }
  })
}
export function verificationProfile(env) {
  if (env.CP_MODE === 'local-trusted') throw Error('A verificação independente exige Docker.')
  const adapter = realpathSync(env.CP_ADAPTER)
  const rel = relative(realpathSync(env.CP_REPO), adapter)
  if (!isAbsolute(rel) && !rel.startsWith('..' + sep))
    throw Error('O adaptador de verificação precisa ficar fora do clone.')
  const { runtime, adapterId } = execution(env, adapter, true)
  return { image: runtime.image, adapter: adapterId }
}

export function measureVerification(job, env) {
  const { image, adapter } = verificationProfile(env)
  if (adapter !== job.adapter || image !== job.image)
    throw Error('Ambiente ou adaptador independente divergente.')
  const repo = realpathSync(env.CP_REPO)
  if (!job.repo || env.CP_GITHUB_REPO?.toLowerCase() !== job.repo.toLowerCase())
    throw Error('Repositório do verificador divergente.')
  const commit = ref(job.commit),
    parent = ref(job.heads[job.target].sha)
  if (env.CP_FETCH === '1') {
    if (!trustedOrigin(git(repo, 'remote', 'get-url', 'origin'), job.repo)) throw Error('Origin divergente.')
    git(
      repo,
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      'origin',
      ...[job.base, ...job.heads.map((h) => h.sha), commit].map(ref),
    )
  }
  if (hash(candidateBlob(repo, parent, commit, job.tree, job.path)) !== job.contentHash)
    throw Error('Conteúdo divergente da proposta aprovada.')
  // Uma cópia privada e imutável para as três rodadas. Nenhum artefato do executor inicial.
  const home = mkdtempSync(resolve(tmpdir(), 'counter-verifier-'))
  try {
    const copy = resolve(home, 'protected')
    writeFileSync(copy, readFileSync(realpathSync(env.CP_ADAPTER)), { mode: 0o555, flag: 'wx' })
    const settings = {
      ...env,
      CP_ADAPTER: copy,
      CP_FETCH: '0',
      CP_REPEAT: String(job.repeat),
      CP_ARTIFACT_DIR: '',
      CP_DISTRIBUTE: '0',
      CP_REUSE_TREE: '0',
    }
    const verification = { image, adapter, until: job.until }
    return verificationGroups(job).flatMap(({ heads, rules }) => {
      const reports = measureJob({ repo: job.repo, base: job.base, heads, rules, verification }, settings)
      return reports.map((report, i) => ({
        ...report,
        ruleId: rules[i].id,
        contractId: hash(revisionContent(rules[i])),
      }))
    })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// As medições de Git e Docker são síncronas. A thread principal continua renovando a reserva.
if (!isMainThread && workerData?.measure) {
  const timing = { probeMs: 0 }
  const reports = workerData.verify
    ? measureVerification(workerData.job, workerData.settings)
    : measureJob(workerData.job, workerData.settings, timing)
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
      'CP_DISTRIBUTE',
      'CP_URL',
      'CP_ARTIFACT_DIR',
      'CP_ARTIFACT_TTL_SECONDS',
      'CP_ARTIFACT_MAX_BYTES',
    ].map((k) => [k, env[k]]),
  )
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CP_')))
  const thread = new Worker(new URL(import.meta.url), {
    env: childEnv,
    workerData: { measure: true, verify: !renew, job, settings },
  })
  let timer
  try {
    return await new Promise((resolve, reject) => {
      if (renew)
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
  if (env.CP_REPLAY === '1' && env.CP_MODE === 'local-trusted')
    throw Error('A reprodução de incidentes exige Docker.')
  const independent = env.CP_KEY.startsWith('cpv_')
  const profile = independent ? verificationProfile(env) : null
  const image = !independent && env.CP_REPLAY === '1' ? replayImage() : null
  const api = async (method, payload) => {
    // Depois de um ensaio demorado a conexão anterior pode ter expirado no proxy.
    const retries = method === 'claim' ? 0 : 2
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(
          new URL((independent ? '/api/verifier/' : '/api/runner/') + method, base),
          {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(20000),
            headers: {
              authorization: 'Bearer ' + env.CP_KEY,
              'content-type': 'application/json',
              connection: 'close',
            },
            body: JSON.stringify(payload),
          },
        )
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
        await timers.setTimeout(500 * 2 ** attempt)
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
  const distributed = !independent && env.CP_DISTRIBUTE === '1'
  const executor = distributed ? execution(env, realpathSync(env.CP_ADAPTER)).executor : undefined
  const deliver = async (payload) => {
    try {
      return await api('complete', payload)
    } catch (error) {
      // Entre a renovação e a resposta, o projeto pode cancelar o trabalho
      // ou atribuir o estado a outro processo. Não interromper toda a fila.
      if (error.status !== 409) throw error
      console.error('Resultado recusado. Confira a reserva e a revisão no painel.')
      return null
    }
  }
  let jobId
  for (;;) {
    const job = await api(
      'claim',
      independent
        ? { protocol: 1, ...profile }
        : {
            protocol: 1,
            coverage: 1,
            riskExpansion: 1,
            mergeGroup: 1,
            handoff: 1,
            ...(image && { replay: 1, replayImage: image, deliveries: 1 }),
            ...(distributed && { states: 1, executor, jobId }),
            contracts: [2],
            profiles: ['events', ...profileTypes],
          },
    )
    if (job.incompatible) {
      if (!job.idle || job.reason !== 'replay_image') throw Error('Versão do executor incompatível.')
      if (once) throw Error('A reprodução pendente exige outra imagem do PostgreSQL.')
    }
    if (job.idle) {
      if (once) {
        // Uma parte entregue não permite sinalizar aprovação do trabalho.
        if (jobId) process.exitCode = 1
        return
      }
      await timers.setTimeout(8000)
      continue
    }
    const { lease, ...request } = job
    const proof = {
      id: job.id,
      lease,
      ...(job.replay && { revision: job.replay.revision }),
      ...(job.mask !== undefined && { mask: job.mask, revision: job.revision }),
    }
    if (independent) {
      let payload
      try {
        const { reports } = await measureWithLease(request, env)
        payload = Buffer.byteLength(JSON.stringify(reports)) < 1699000 ? { reports } : { error: true }
      } catch {
        payload = { error: true }
        console.error('Verificação inconclusiva. Confira o ambiente e a revisão.')
      }
      const result = await deliver({ ...proof, revision: job.revision, ...profile, ...payload })
      if (result) console.log(job.id, result.status)
      if (once) {
        if (!result || payload.error) process.exitCode = 2
        return
      }
      continue
    }
    if (job.replay) {
      let trials
      try {
        if (!image) throw Error('Reprodução desabilitada.')
        trials = await replayTrials(job.replay, image, () => api('extend', proof))
      } catch (error) {
        if (error.status !== 409) await deliver({ ...proof, error: true })
        console.error(error.code === 'timeout' ? 'Tempo de reprodução esgotado.' : 'Reprodução interrompida.')
        if (once) {
          process.exitCode = 2
          return
        }
        continue
      }
      const result = await deliver({ ...proof, trials })
      if (result) console.log(job.id, result.status)
      if (once) {
        if (!result) process.exitCode = 2
        else if (result.status !== 'passed') process.exitCode = 1
        return
      }
      continue
    }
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
        for (const field of ['cacheHits', 'cacheMisses'])
          if (batch.timing[field] !== undefined) timing[field] = (timing[field] ?? 0) + batch.timing[field]
      }
    } catch (error) {
      if (error.status !== 409) await deliver({ ...proof, error: true })
      console.error('Trabalho rejeitado ou não executado.', error.message.split('\n')[0].slice(0, 150))
      if (once) {
        process.exitCode = 2
        return
      }
      continue
    }
    const result = await deliver({ ...proof, reports, timing })
    if (!result) {
      if (!once) continue
      process.exitCode = 2
      return
    }
    console.log(job.id, result.status)
    if (once) {
      if (job.mask !== undefined && result.status === 'running') {
        jobId = job.id
        continue
      }
      if (result.status !== 'passed') process.exitCode = 1
      return
    }
  }
}
if (isMainThread && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.includes('--verification-profile'))
      console.log(JSON.stringify(verificationProfile(process.env)))
    else await work(process.env, process.argv.includes('--once'), process.argv.includes('--check'))
  } catch (e) {
    console.error('Falha do executor.', e.message, e.cause?.code || '')
    process.exitCode = 2
  }
}
