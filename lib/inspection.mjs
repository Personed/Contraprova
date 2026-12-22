import { analyze, code, orderAnalysis, validate } from './matrix.mjs'

export const inspectionFormat = 'counter/inspection/1'
export const isId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)
export const isCommit = (sha) => typeof sha === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)

export function reference(value) {
  if (isId(value)) return { kind: 'run', id: value }
  if (typeof value !== 'string') return null
  const [kind, id, ...more] = value.split(':')
  if (more.length) return null
  if (kind === 'pr' && /^[1-9]\d{0,9}$/.test(id)) return { kind, id: Number(id) }
  if ((kind === 'sha' && isCommit(id)) || (['run', 'case'].includes(kind) && isId(id))) return { kind, id }
  return null
}

// O relatório pode conter dados de entrada, eventos e nomes particulares.
// Projetar apenas as leituras escalares e a posição da evidência original.
const scalar = (value) => (typeof value === 'boolean' || Number.isFinite(value) ? value : null)

function stepOf(s) {
  return {
    mask: s.mask,
    status: s.status,
    value: s.status === 'unknown' ? null : scalar(s.reading ?? s.value),
    reason: s.reason ?? null,
    commit: s.commit ?? null,
    tree: s.tree ?? null,
    evidence: s.evidence,
    simulated: s.simulated,
    matrixEvidence: s.matrixEvidence,
    different: s.different ?? null,
    maskedBy: s.maskedBy ?? null,
    dependency: s.dependency ?? null,
    letter: s.letter ?? null,
    target: s.target ?? null,
    reopened: s.reopened ?? false,
  }
}

export function inspectReport(input, { revision = null, freshness = 'offline', source = 'offline' } = {}) {
  const report = validate(input)
  const { commits, branches, repeat = 1, contract, expected } = report
  if (
    (commits !== undefined &&
      (!Array.isArray(commits) || commits.length !== branches.length + 1 || !commits.every(isCommit))) ||
    !Number.isInteger(repeat) ||
    repeat < 1 ||
    repeat > 5
  )
    throw Error('Relatório inválido.')
  const s = analyze(report)
  const { executed, plans } = report.sequences ? orderAnalysis(report) : { executed: [], plans: [] }
  const rows = report.rows
    .map((row, i) => {
      const mask = row.mask
      const metric = s.metrics?.[mask]
      const event = s.deviations?.find((d) => d.mask === mask)
      const status = s.unknown.includes(mask) ? 'unknown' : s.failed.includes(mask) ? 'failed' : 'passed'
      return {
        mask,
        status,
        value: status === 'unknown' ? null : scalar(metric?.value ?? row.value),
        reason: metric?.reason ?? row.error ?? event?.reason ?? null,
        evidence: '#/rows/' + i,
      }
    })
    .sort((a, b) => a.mask - b.mask)
  return {
    format: inspectionFormat,
    source,
    freshness,
    revision,
    reviewPath: revision ? '/#execucoes/' + revision.project + '/' + revision.run : null,
    commits: commits ?? [],
    repeat,
    type: contract?.type ?? 'legacy',
    expected:
      contract?.type === 'performance'
        ? expected.budgetMs
        : contract?.type === 'visual'
          ? expected.maxChanged
          : scalar(expected),
    matrix: {
      status: s.status,
      comparison: s.comparison,
      finalPassed: s.finalPassed,
      count: s.count,
      passed: s.passed,
      minimal: s.minimal.map(code),
      rows,
      rollout: {
        total: s.rollout.total,
        passed: s.rollout.passed,
        failed: s.rollout.failed,
        unknown: s.rollout.unknown,
      },
    },
    sequences: executed.map(({ order, status, elapsedMs, steps }) => ({
      order,
      status,
      elapsedMs,
      steps: steps.map(stepOf),
    })),
    plans: plans.map(
      ({ order, rollback, delivery, status, elapsedMs, irreversible, recommendation, steps }) => ({
        order,
        rollback,
        deliveryStatus: delivery.status,
        status,
        elapsedMs,
        irreversible: irreversible ?? null,
        recommendation,
        steps: steps.map(stepOf),
      }),
    ),
  }
}
