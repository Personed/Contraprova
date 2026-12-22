// O alvo é identificado pelo número de PR, não pelo nome da branch ou do agente.
export function judgeCheck(summary, { pr, heads, policy, group }) {
  const index = group ? 0 : heads.findIndex((h) => h.pr === pr)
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
  const blocked =
    Boolean(summary.skipped?.length) ||
    (!group && policy.checkScope === 'individual' ? individual !== 'passed' : summary.status !== 'passed')
  return { individual, involving, others, blocked }
}

function describeSelection(selection, heads) {
  if (!selection) return []
  const { candidates, budget, states, unavailable } = selection
  const lines = [
    'Orçamento · ' + heads.length + ' de ' + budget + ' PRs · ' + states + ' estados possíveis por regra',
  ]
  if (selection.ranked && !selection.graph)
    lines.push('Sem contratos ou recursos indexados para o alvo. Prioridade por histórico e arquivos.')
  for (const { pr } of heads.slice(1)) {
    const c = candidates.find((x) => x.pr === pr)
    const signals = [
      c.decision === 'pinned' && 'fixado pelo titular',
      c.decision === 'available' && 'vaga disponível',
      c.contracts && (c.contracts === 1 ? '1 contrato em comum' : c.contracts + ' contratos em comum'),
      c.resources && (c.resources === 1 ? '1 recurso em comum' : c.resources + ' recursos em comum'),
      c.history && (c.history === 1 ? '1 interação no histórico' : c.history + ' interações no histórico'),
      c.files && (c.files === 1 ? '1 arquivo em comum' : c.files + ' arquivos em comum'),
      c.uncertain && 'vínculo incerto',
    ].filter(Boolean)
    lines.push('#' + pr + ' · ' + (signals.join(' · ') || 'desempate pelo número do PR'))
  }
  const list = (ids) => ids.map((n) => '#' + n).join(', ')
  const outside = candidates.filter((c) => c.decision === 'excluded').map((c) => c.pr)
  if (outside.length)
    lines.push(
      list(outside) + (outside.length === 1 ? ' · excluído pelo titular' : ' · excluídos pelo titular'),
    )
  if (unavailable.length) lines.push('Fixações indisponíveis · ' + list(unavailable))
  if (selection.targetPartial)
    lines.push('A lista de arquivos do alvo é parcial. A comparação de risco pode omitir interações.')
  if (candidates.some((c) => c.partial))
    lines.push('Lista de arquivos possivelmente parcial para comparar risco.')
  return lines
}

export function scopeDescription({
  pr,
  ref,
  base,
  heads,
  policy,
  excluded = [],
  partial = false,
  audit,
  selection,
  coverage: plan,
  group,
}) {
  if (group)
    return [
      'Fila de merge · ' + group.sha.slice(0, 12) + ' · base ' + ref + ' @ ' + base.slice(0, 12),
      'Grupo obrigatório · ' +
        heads[0].members.map((m) => '#' + m.pr + ' @ ' + m.sha.slice(0, 12)).join(' + '),
      'Comparação da base com o commit integrado da fila.' + (audit ? ' ' + audit.trim() : ''),
    ].join('\n')
  const individual = policy.checkScope === 'individual'
  const participants = heads.map(
    (h) => '#' + h.pr + (h.pr === pr || !individual ? ' obrigatório' : ' exploratório'),
  )
  const target = heads.find((h) => h.pr === pr)
  const coverage = excluded.length ? ' · fora da matriz ' + excluded.map((n) => '#' + n).join(', ') : ''
  const estimate = plan
    ? [
        'Plano ' +
          { exhaustive: 'exaustivo', pairs: 'por pares', triples: 'por trios' }[plan.mode] +
          ' · ' +
          plan.initial.length +
          ' iniciais · até ' +
          Math.min(plan.limit, plan.universe.length) +
          ' de ' +
          plan.universe.length +
          ' estados por regra · até ' +
          plan.estimate.maximum +
          ' avaliações antes das repetições' +
          (plan.mode === 'exhaustive' ? '' : ' · semente ' + plan.seed),
      ]
    : []
  return [
    'Base ' +
      ref +
      ' @ ' +
      base.slice(0, 12) +
      ' · política ' +
      (individual ? 'individual' : 'de lote obrigatório'),
    'PRs selecionados · ' + participants.join(', ') + coverage + (partial ? ' · lista parcial de PRs' : ''),
    ...describeSelection(selection, heads),
    ...estimate,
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
  if (checks.group)
    return (
      name +
      ' · fila ' +
      checks.group.sha.slice(0, 12) +
      ' · ' +
      outcomes[summary.status] +
      ' · ' +
      summary.passed +
      '/' +
      summary.count +
      ' estados aprovados'
    )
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
