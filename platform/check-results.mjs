// O alvo é identificado pelo número de PR, não pelo nome da branch ou do agente.
export function judgeCheck(summary, { pr, heads, policy }) {
  const index = heads.findIndex((h) => h.pr === pr)
  if (index < 0 || 2 ** heads.length !== summary.count) throw Error('Alvo ou cobertura incompatível.')
  const mask = 1 << index
  const individual = summary.status.endsWith('-base')
    ? summary.status
    : summary.unknown.includes(mask)
      ? 'incomplete'
      : summary.failed.includes(mask)
        ? 'failed'
        : 'passed'
  const involving = summary.minimal.filter((m) => m & mask)
  const others = summary.minimal.filter((m) => !(m & mask))
  const blocked = policy.checkScope === 'individual' ? individual !== 'passed' : summary.status !== 'passed'
  return { individual, involving, others, blocked }
}

export function scopeDescription({ pr, ref, base, heads, policy, excluded = [], partial = false, audit }) {
  const individual = policy.checkScope === 'individual'
  const participants = heads.map(
    (h) => '#' + h.pr + (h.pr === pr || !individual ? ' obrigatório' : ' exploratório'),
  )
  const target = heads.find((h) => h.pr === pr)
  const coverage = excluded.length ? ' · fora da matriz ' + excluded.map((n) => '#' + n).join(', ') : ''
  return [
    'Base ' +
      ref +
      ' @ ' +
      base.slice(0, 12) +
      ' · política ' +
      (individual ? 'individual' : 'de lote obrigatório'),
    'PRs selecionados · ' + participants.join(', ') + coverage + (partial ? ' · lista parcial de PRs' : ''),
    'Diff auditado · PR #' + pr + ' @ ' + target.sha.slice(0, 12) + (audit ? ' · ' + audit.trim() : ''),
  ].join('\n')
}

const outcomes = {
  'failed-base': 'base divergente',
  'unknown-base': 'base inconclusiva',
  incomplete: 'inconclusivo',
  failed: 'divergiu',
  passed: 'passou',
}
export function resultDescription(name, summary, checks, decision) {
  const group = (mask) =>
    checks.heads
      .filter((_, i) => mask & (1 << i))
      .map((h) => '#' + h.pr)
      .join('+') || 'base'
  const labels = (items) => items.map(group).join(', ')
  return [
    name +
      ' · PR #' +
      checks.pr +
      ' individual · ' +
      outcomes[decision.individual] +
      ' · lote ' +
      summary.passed +
      '/' +
      summary.count +
      ' estados aprovados',
    decision.involving.length && 'Mínimos com o alvo · ' + labels(decision.involving),
    decision.others.length && 'Outros mínimos · ' + labels(decision.others),
    summary.unknown.length && 'Inconclusivos · ' + labels(summary.unknown),
    summary.pending?.length && 'Mínimo pendente · ' + labels(summary.pending.map((x) => x.mask)),
  ]
    .filter(Boolean)
    .join('\n')
}
