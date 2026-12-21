import { analyze, indices, letters } from '../lib/matrix.mjs'

const format = new Intl.NumberFormat('pt-BR')
function number(value) {
  return value === null ? '—' : format.format(value)
}
function difference(value, expected) {
  if (value === null) return '—'
  const delta = BigInt(value) - BigInt(expected)
  return (delta > 0n ? '+' : '') + number(delta)
}
// O valor em destaque e a rota precisam se referir à mesma combinação, inclusive com vários mínimos.
function measurement(report) {
  const summary = analyze(report)
  const rows = [...report.rows]
    .sort((a, b) => a.mask - b.mask)
    .map((row) => {
      const error = summary.metrics?.[row.mask].reason
      return error ? { mask: row.mask, value: null, error } : row
    })
  const mask = summary.status.endsWith('-base')
    ? 0
    : (summary.minimal[0] ?? summary.failed[0] ?? summary.unknown[0] ?? summary.count - 1)
  const order = [...indices(mask), ...indices((summary.count - 1) ^ mask)]
  const path = [rows[0]]
  for (const i of order) path.push(rows[path.at(-1).mask | (1 << i)])
  return { summary, mask, row: rows[mask], path, labels: ['Base', ...order.map((i) => letters[i])] }
}
// Os dados são discretos. Um estado sem medição interrompe o traçado.
function trend({ path, labels, summary }, expected) {
  if (typeof expected !== 'number') {
    const steps = path.map(({ mask, value }, i) => {
      const verdict = value === null ? 'Inconclusivo' : summary.failed.includes(mask) ? 'Divergiu' : 'Passou'
      return '<li>' + labels[i] + ' · ' + verdict + '</li>'
    })
    return (
      '<figure class="trend"><figcaption>Ordem simulada</figcaption><ol>' + steps.join('') + '</ol></figure>'
    )
  }
  const values = [expected, ...path.map((x) => x.value).filter((x) => x !== null)]
  const min = Math.min(...values),
    max = Math.max(...values)
  const y = (v) => (min === max ? 90 : 138 - 100 * ((v - min) / (max - min)))
  const points = path.map(({ value }, i) => ({
    x: 34 + (376 * i) / (path.length - 1),
    y: value === null ? 90 : y(value),
    value,
    label: labels[i],
  }))
  const aria = points
    .map((p) => p.label + ' ' + (p.value === null ? 'sem medição' : number(p.value)))
    .join(', ')
  const segments = points
    .map((p, i) => {
      const a = points[i - 1]
      if (!a || p.value === null || a.value === null) return ''
      return `<path fill="url(#area)" d="M${a.x} 158 V${a.y} L${p.x} ${p.y} V158Z"/><path fill="none" stroke="currentColor" stroke-width="2.4" d="M${a.x} ${a.y}L${p.x} ${p.y}"/>`
    })
    .join('')
  const markers = points
    .map(({ x, y, value, label }, i) => {
      const first = points.findIndex((p) => p.value === value) === i
      const text = number(value)
      const highlight = value !== null && value !== expected
      const marker =
        value === null
          ? `<text x="${x}" y="96">?</text>`
          : `<circle cx="${x}" cy="${y}" r="${highlight ? 5 : 4}" fill="${highlight ? 'currentColor' : '#101010'}" stroke="currentColor" stroke-width="2"/>`
      return `${marker}<text x="${x}" y="180">${label}</text>${first && value !== null && text.length <= 7 ? `<text x="${x}" y="${y - 16}" class="${highlight ? 'accent' : ''}">${text}</text>` : ''}`
    })
    .join('')
  const o = summary.rollout
  return `<figure class="trend">
    <figcaption class="between"><strong>Valor por etapa</strong><small>Ordem simulada</small></figcaption>
    <svg viewBox="0 0 444 192" role="img" aria-label="Simulação. ${aria}">
      <defs><linearGradient id="area" gradientUnits="userSpaceOnUse" x1="0" y1="38" x2="0" y2="158"><stop stop-color="#ff7529" stop-opacity=".32"/><stop offset="1" stop-color="#ff7529" stop-opacity="0"/></linearGradient></defs>
      <g stroke="#323232" stroke-dasharray="3 4">${[38, 71, 104, 138].map((a) => `<path d="M12 ${a}H432"/>`).join('')}${points.map(({ x }) => `<path d="M${x} 30V155"/>`).join('')}</g>
      <path d="M12 ${y(expected)}H432" stroke="#888" stroke-dasharray="5 4"/>
      ${segments}<g text-anchor="middle">${markers}</g>
    </svg>
    <small><b>${o.failed} de ${o.total}</b> ordens com divergência${o.unknown ? ' · ' + o.unknown + ' inconclusivas' : ''}</small>
   </figure>`
}

export { number, difference, measurement, trend }
