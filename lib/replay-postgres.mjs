// Exclusivo do executor. Não montar clone, adaptador, arquivos do usuário ou socket do Docker.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { compileReplay, reduceMigration, replayRevision } from './replay.mjs'
import { deliveryFormat } from './deliveries.mjs'
import { compileDeliveries } from './delivery-postgres.mjs'

const options = {
  encoding: 'utf8',
  timeout: 10000,
  maxBuffer: 32768,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { PATH: process.env.PATH },
  windowsHide: true,
}
const pinned = (image) => typeof image === 'string' && /^sha256:[0-9a-f]{64}$/.test(image)
export function replayImage() {
  try {
    const image = execFileSync(
      'docker',
      ['image', 'inspect', '--format', '{{.Id}}', 'pgvector/pgvector:pg17'],
      options,
    ).trim()
    if (pinned(image)) return image
  } catch {}
  throw Error('Baixe pgvector/pgvector:pg17 no Docker local para habilitar a reprodução.')
}

// O SQL chega apenas por stdin. O usuário local ganha acesso por peer no socket privado.
// O limite interno também encerra o container se o executor perder a conexão.
const start = [
  'umask 077',
  'initdb -D /tmp/data -E UTF8 --locale=C --auth-local=peer --auth-host=scram-sha-256 --no-sync >/dev/null',
  'pg_ctl -D /tmp/data -l /tmp/postgres.log -o "-F -k /tmp -c listen_addresses= -c shared_buffers=16MB -c jit=off" -w start >/dev/null',
  "trap 'pg_ctl -D /tmp/data -m immediate -w stop >/dev/null' EXIT",
  'psql -X -qAt -v ON_ERROR_STOP=1 -h /tmp -d postgres',
].join('\n')

export function runEphemeral(sql, image, { exec = execFileSync, timeoutMs = 30000 } = {}) {
  if (!pinned(image)) throw Error('Imagem de reprodução inválida.')
  const name = 'counter-replay-' + randomBytes(16).toString('hex')
  const args = [
    'run',
    '--name',
    name,
    '--rm',
    '--pull=never',
    '--interactive',
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=postgres',
    '--log-driver=none',
    '--pids-limit=64',
    '--cpus=1',
    '--memory=384m',
    '--memory-swap=384m',
    '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=192m,mode=1777',
    '--tmpfs=/var/lib/postgresql/data:rw,noexec,nosuid,nodev,size=1m',
    '--entrypoint=/usr/bin/env',
    image,
    '-i',
    'PATH=/usr/lib/postgresql/17/bin:/usr/bin:/bin',
    'HOME=/tmp',
    'LANG=C',
    'TZ=UTC',
    'timeout',
    '-k',
    '2',
    '25',
    '/bin/sh',
    '-ec',
    start,
  ]
  try {
    const output = exec('docker', args, {
      ...options,
      stdio: ['pipe', 'pipe', 'pipe'],
      input: sql,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    })
    return JSON.parse(output)
  } catch (err) {
    // Não propagar mensagens do servidor, do daemon, SQL ou credenciais.
    try {
      exec('docker', ['rm', '-f', '-v', name], options)
    } catch {
      // --rm pode ter terminado antes do comando de limpeza.
      try {
        const found = exec('docker', ['ps', '-aq', '--filter', 'name=^/' + name + '$'], options)
        if (found.trim()) throw Error()
      } catch {
        throw Error('Não foi possível confirmar o descarte do PostgreSQL efêmero.')
      }
    }
    const timeout = err.code === 'ETIMEDOUT' || err.status === 124
    throw Object.assign(Error(timeout ? 'Tempo de reprodução esgotado.' : 'Falha no PostgreSQL efêmero.'), {
      code: timeout ? 'timeout' : 'database',
    })
  }
}

export async function replayTrials(replay, image, renew) {
  if (replay.image !== image) throw Error('Imagem divergente da reserva.')
  if (replay.revision !== replayRevision(replay, replay.plan)) throw Error('Versão de reprodução divergente.')
  const sql =
    replay.plan.format === deliveryFormat
      ? compileDeliveries(replay.plan)
      : compileReplay(replay.plan, replay.clock)
  const smaller = replay.plan.format === deliveryFormat ? null : reduceMigration(replay.plan)
  const reducedSql = smaller && compileReplay(smaller.plan, replay.clock)
  const trials = []
  for (let i = 0; i < 2; i++) {
    await renew()
    const trial = runEphemeral(sql, image)
    if (reducedSql) {
      await renew()
      trial.reduced = runEphemeral(reducedSql, image)
    }
    trials.push(trial)
  }
  return trials
}
