// O seletor aceita somente os comandos conhecidos. Nunca vem da regra ou do clone.
export const runtimes = {
  node: {
    image:
      'node:24.11.1-bookworm-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57',
    file: 'adapter.mjs',
    command: ['node', '/adapter.mjs'],
  },
  python: {
    image:
      'python:3.13.9-slim-bookworm@sha256:b685a4fa58bb19d1814d78a1ec0f0208f351452724f78b20212c984d6e124a34',
    file: 'adapter.py',
    command: ['python3', '-I', '-B', '/adapter.py'],
  },
  go: {
    image: 'golang:1.25.4-bookworm@sha256:e17419604b6d1f9bc245694425f0ec9b1b53685c80850900a376fb10cb0f70cb',
    file: '.build/adapter-go',
    command: ['/adapter-go'],
  },
  rust: {
    image:
      'rust:1.85.0-slim-bookworm@sha256:1829c432be4a592f3021501334d3fcca24f238432b13306a4e62669dec538e52',
    file: '.build/adapter-rust',
    command: ['/adapter-rust'],
  },
}

export function selectRuntime(env) {
  const name = env.CP_RUNTIME
  if (!name) return { image: env.CP_DOCKER_IMAGE || 'node:24-alpine', command: runtimes.node.command }
  if (!Object.hasOwn(runtimes, name) || env.CP_MODE === 'local-trusted')
    throw Error('Use CP_RUNTIME node, python, go ou rust com Docker.')
  if (env.CP_DOCKER_IMAGE && env.CP_DOCKER_IMAGE !== runtimes[name].image)
    throw Error('Remova CP_DOCKER_IMAGE para usar a imagem fixada por CP_RUNTIME.')
  return runtimes[name]
}

export const isolation = [
  'run',
  '--rm',
  '--pull=never',
  '--network',
  'none',
  '--read-only',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--pids-limit',
  '64',
  '--user',
  '1000:1000',
]

// A prova e o kit de conformidade usam o mesmo isolamento e a mesma linha de comando.
export function measurementArgs({ image, command }, cwd, adapter, repetition) {
  return [
    ...isolation,
    ...(repetition !== undefined ? ['-e', 'COUNTER_REPETITION=' + repetition] : []),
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
}
