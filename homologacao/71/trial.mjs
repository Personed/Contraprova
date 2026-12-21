import { publicEncrypt, randomBytes, createHmac, sign } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { encrypt, hash, context } from '../../platform/common.mjs'
import { authenticate } from '../../platform/accounts.mjs'
import { changeRule, createRule, workerKey } from '../../platform/projects.mjs'

const recipient =
  '-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAmbrjwYGVygImuWgGEzF/\nMrAE4QXQmn0qY/X4Kcr3jGuPDnSfJuDIMYO2bv5JNaULCLwOF3IfMROgjixgGL/s\n9IsT4Cds89R/8dKOMDiL6sYCNU3dGJTdIkc4wFsSOmokYLq1B9xWcDlR9rSdf/S7\nwknfbcfUnqB9XgIE63L1gH+jVPvPI+gQOm1uRgg16w/BNc8Bb8MOGhXiz7Wsab+p\nIcNmgQwV+lMBV1pde4ZRDPqYYPS4t+toO59C6ihk738H81jg3kZS0lsbJPbfU6O1\nc+EhNq3dbDmRrHVmdHgoCyIzSCce9rsgDa3QZlP2TEugPc4bAydD5rSPIQF3E0HC\nvxoAtjlocuOgcZ3VhYrGwof9PBbSiGjlvM11cUSQg4fiqhIj1iWS9ZoQFDaprxTS\nvDct+DngArjjZv319cYkyjloIzRUVYcNCYzWL3HJlgicDjMPa1xHLPX14KJM9rpF\nI0eKpWgvQmN8Gcm7O5DObJYiii83ksVi+6FSoKFoabcBAgMBAAE=\n-----END PUBLIC KEY-----\n'
const baseFingerprint = '7e8fca32f05c697067934d6aa751b14c7d6525c25324af3fe8be81e4acad6760'
const expected = [
  '4a72139bbac59c38d741a8d67d4c9fadd2b8bf69dcf2aff1fb265b014a23b3d8',
  '4e638315cd7a8e8fd66a288a1ac855a79eb83106f2d8f33381a771f88fcff1a2',
]
const repo = 'personed/counter-piloto-71'
const name = 'Limite inclusivo · ensaio temporário 71'
const cutoff = 1797872568000
const ensure = (b) => {
  if (!b) throw Error('Fora do escopo do ensaio')
}
const encode = (x) => Buffer.from(JSON.stringify(x)).toString('base64url')

// Uma credencial restrita a leitura do repositório de laboratório, durante uma única operação.
async function reading(env, p, op) {
  const now = Math.floor(Date.now() / 1000)
  const body =
    encode({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    encode({ iss: env.GITHUB_APP_ID, iat: now - 60, exp: now + 300 })
  const jwt =
    body +
    '.' +
    sign('RSA-SHA256', Buffer.from(body), env.GITHUB_PRIVATE_KEY.replaceAll('\\n', '\n')).toString(
      'base64url',
    )
  async function request(path, token, method = 'GET', data) {
    const res = await fetch('https://api.github.com' + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json',
        'user-agent': 'Counter-71',
        'content-type': 'application/json',
      },
      body: data && JSON.stringify(data),
    })
    if (!res.ok) {
      console.warn('Leitura do laboratório', res.status)
      throw Error('GitHub')
    }
    return res.status === 204 ? null : res.json()
  }
  const { token } = await request('/app/installations/' + p.github.install + '/access_tokens', jwt, 'POST', {
    repository_ids: [p.github.repoId],
    permissions: { contents: 'read', checks: 'read' },
  })
  try {
    return await op(token, (path) => request('/repos/' + repo + path, token))
  } finally {
    await request('/installation/token', token, 'DELETE').catch(() =>
      console.warn('Token de leitura expirará no GitHub.'),
    )
  }
}

// Nunca fazer checkout, instalar dependências ou executar código de PR no serviço web.
async function snapshot(token, base, head) {
  const cwd = await mkdtemp(join(tmpdir(), 'counter71-'))
  try {
    const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
    async function git(args, extra = {}) {
      return (
        await promisify(execFile)('git', args, {
          cwd,
          env: { ...env, ...extra },
          timeout: 25000,
          maxBuffer: 180000,
        })
      ).stdout.trim()
    }
    await git(['init', '--bare', '-q'])
    await git(
      [
        'fetch',
        '-q',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-write-fetch-head',
        'https://github.com/' + repo + '.git',
        'refs/heads/main:refs/heads/main',
        'refs/heads/ensaio/limite-71:refs/heads/ensaio/limite-71',
      ],
      {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
        GIT_CONFIG_VALUE_0:
          'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64'),
      },
    )
    ensure(
      (await git(['rev-parse', 'main'])) === base && (await git(['rev-parse', 'ensaio/limite-71'])) === head,
    )
    ensure((await git(['diff', '--name-only', base, head])) === 'test/limite.test.mjs')
    await git(['bundle', 'create', 'repo.bundle', 'refs/heads/main', 'refs/heads/ensaio/limite-71'])
    const bytes = await readFile(join(cwd, 'repo.bundle'))
    ensure(bytes.length < 100000)
    return bytes.toString('base64')
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

// O destinatário é o executor descartável. Nenhum token do GitHub, cookie ou credencial de banco sai do host.
function seal(data) {
  const k = randomBytes(32)
  const envelope = publicEncrypt({ key: recipient, oaepHash: 'sha256' }, k).toString('base64')
  return envelope + '.' + encrypt(k.toString('hex'), 'counter-lab-71', JSON.stringify(data))
}

async function lab(api, env, secret, op) {
  const password = createHmac('sha256', secret).update('integration-71').digest('hex')
  const auth = await authenticate(api.store, env, 'login', { name: 'integracao71', password })
  try {
    return await api.store.tx(async (db) => {
      const ctx = await context(db, auth.cookie, auth.body.workspace)
      const projects = await db.list('project', ctx.ws.id)
      const p = projects[0]
      ensure(
        ctx.role === 'owner' &&
          ctx.actor === 'integracao71' &&
          projects.length === 1 &&
          p.name === 'GitHub 71' &&
          p.github?.repoId === 1505877345 &&
          p.github.repo === repo &&
          p.base === 'main',
      )
      return op(db, ctx, p)
    })
  } finally {
    await authenticate(api.store, env, 'logout', {}, auth.cookie)
  }
}
async function cleanup(api, env, secret, db) {
  await lab(api, env, secret, async (tx, ctx, p) => {
    const rule = (await tx.list('rule', p.id)).find((x) => x.name === name && x.status === 'approved')
    if (rule) {
      if (p.workerHash) await workerKey(tx, ctx, p, true)
      await changeRule(tx, ctx, p, { ruleId: rule.id, status: 'archived' })
    }
  })
  await db.query("UPDATE pilot_worker_71 SET parcel=NULL, phase='closed' WHERE slot=1")
  console.log('Ensaio 71 encerrado. Chave revogada e política estática restaurada.')
}

export async function trial(api, env, secret, db) {
  ensure(
    env.APP_URL === 'https://counter-piloto-71-p1y0.onrender.com' &&
      env.STRIPE_CHECKOUT_PAUSED === '1' &&
      !env.STRIPE_SECRET_KEY,
  )
  await db.query(
    "CREATE TABLE IF NOT EXISTS pilot_worker_71(slot integer primary key check(slot=1),phase text NOT NULL,parcel text,results jsonb NOT NULL DEFAULT '[]'::jsonb)",
  )
  const prior = (await db.query('SELECT phase FROM pilot_worker_71 WHERE slot=1')).rows[0]
  if (prior) {
    if (prior.phase !== 'closed') await cleanup(api, env, secret, db)
    return
  }
  if (Date.now() >= cutoff) return
  const p = await lab(api, env, secret, async (tx, ctx, p) => {
    const batches = await tx.list('checkBatch', p.id)
    ensure(
      batches.length === 1 &&
        batches[0].pr === 1 &&
        !p.workerHash &&
        !p.requireRuns &&
        !(await tx.count('rule', p.id)),
    )
    return p
  })
  const base = (await api.github.diagnose(p)).sha
  ensure(hash(base) === baseFingerprint)
  const reserve = await db.query(
    "INSERT INTO pilot_worker_71(slot,phase) VALUES (1,'starting') ON CONFLICT DO NOTHING",
  )
  if (reserve.rowCount !== 1) return
  let worker,
    failures = 0,
    index = 0,
    shipped = false
  async function tick() {
    if (Date.now() >= cutoff || index === 2 || failures >= 10) {
      await cleanup(api, env, secret, db)
      return
    }
    try {
      const batch = await api.store.tx((tx) => tx.get('checkBatch', p.id, '1'))
      const head = batch?.heads?.[0]?.sha
      if (batch?.base === base && batch?.heads?.length === 1 && hash(head || '') === expected[index]) {
        if (!shipped) {
          const bundle = await reading(env, p, (t) => snapshot(t, base, head))
          if (!worker) {
            worker = await lab(api, env, secret, async (tx, ctx, project) => {
              ensure(!project.workerHash && project.id === p.id && !(await tx.count('rule', p.id)))
              const rule = await createRule(tx, project, ctx.actor, {
                name,
                unit: 'sucesso',
                input: { limite: 10 },
                expected: 1,
              })
              await changeRule(tx, ctx, project, { ruleId: rule.id, status: 'approved' })
              return (await workerKey(tx, ctx, project, false)).key
            })
          }
          await db.query('UPDATE pilot_worker_71 SET parcel=$1,phase=$2 WHERE slot=1', [
            seal({ worker, bundle, pid: p.id, base, head }),
            'ready' + index,
          ])
          shipped = true
          console.log('Entrega isolada disponível', index + 1)
        } else if (batch.jobId) {
          const job = await api.store.tx((tx) => tx.get('job', p.id, batch.jobId))
          if (job?.timing?.publishMs !== undefined) {
            const c = await reading(env, p, (_, get) => get('/check-runs/' + batch.checkId))
            ensure(
              String(c.app.id) === env.GITHUB_APP_ID &&
                c.name === 'Counter' &&
                c.head_sha === head &&
                c.status === 'completed' &&
                job.receipt &&
                job.runs.length === 1,
            )
            const result = {
              seq: index + 1,
              check: c.id,
              conclusion: c.conclusion,
              job: job.status,
              details: c.details_url === env.APP_URL + '/#execucoes/' + p.id + '/' + job.runs[0],
              publishMs: job.timing.publishMs,
            }
            await db.query(
              'UPDATE pilot_worker_71 SET parcel=NULL,phase=$1,results=results||$2::jsonb WHERE slot=1',
              ['checked' + index, JSON.stringify([result])],
            )
            console.log('Verificação de leitura no GitHub', index + 1, c.conclusion, result.details)
            shipped = false
            index++
          }
        }
      }
    } catch (e) {
      failures++
      console.warn(
        'Etapa do ensaio pendente',
        index + 1,
        failures,
        e.status || e.name,
        (e.stack || '').match(/trial\.mjs:(\d+)/)?.[1],
      )
    }
    setTimeout(run, index === 2 ? 20000 : 6000)
  }
  function run() {
    tick().catch(() => {
      console.warn('Tentando finalizar ensaio')
      setTimeout(run, 12000)
    })
  }
  run()
}
