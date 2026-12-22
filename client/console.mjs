import { inspectFolder, runtimeLabels, explainOrigin, discoveryTarget } from '/lib/discovery.mjs'
import { usesProfile, profileMetric, pixelChange } from '/lib/profiles.mjs'
import { mountLab } from '/app.mjs'
import { incidentSources, incidentBytes, previewIncidents } from '/lib/incidents.mjs'
import { code, size, FORMAT, validate, orderAnalysis } from '/lib/matrix.mjs'
import { canonical, matches, validateContract } from '/lib/measurement.mjs'
import { number, difference, measurement, trend } from '/results.mjs'
const el = (id) => document.getElementById(id)
const app = el('app'),
  dlg = el('dialog')
const iconPaths = {
  menu: 'M3 6h18M3 12h18M3 18h18',
  passed: 'M3 12a9 9 0 1 1 18 0a9 9 0 1 1-18 0 M8 12l3 3 5-6',
  bad: 'M12 3L2 21h20z M12 10v4m0 3h.01',
  pending: 'M3 12a9 9 0 1 1 18 0a9 9 0 1 1-18 0 M12 7v5l3 2',
  search: 'M3 10a7 7 0 1 1 14 0a7 7 0 1 1-14 0M15 15l6 6',
  box: 'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5M12 12v10',
  download: 'M12 3v12m-5-5 5 5 5-5M3 15v6h18v-6',

  home: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  runs: 'M4 12h4l3-8 4 16 3-8h3',
  rules: 'M6 4h12v17H6z M9 4V2h6v2 M9 12l2 2 4-5',
  review: 'M11 3H4v18h16v-8 M10 9l4 4 7-9',
  agent: 'M4 20V10m8 10V4m8 16v-7',
  team: 'M8 11a4 4 0 1 0-.01 0 M1 21a7 7 0 0 1 14 0 M16 4a4 4 0 0 1 0 7 M17 15q5 0 5 6',
  settings: 'M3 7h7m5 0h6M3 17h12m4 0h2 M10 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M15 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  bill: 'M2 5h20v14H2zM2 10h20M6 15h4',
  lab: 'M8 3h8m-6 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3M7 15h10',
  new: 'M12 4v16M4 12h16',
  x: 'M5 5l14 14M19 5 5 19',
  sync: 'M3 12a9 9 0 0 1 16-6l2 3m0-6v6h-6 M21 12A9 9 0 0 1 5 18l-2-3m0 6v-6h6',
  jobs: 'M4 5h16v14H4zM8 9l3 3-3 3M14 15h3',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  user: 'M12 12a4.5 4.5 0 1 0-.01 0 M4 21a8 8 0 0 1 16 0',
  exit: 'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
  spark: 'M10 3l2.4 6.6L19 12l-6.6 2.4L10 21l-2.4-6.6L1 12l6.6-2.4z M19 2v5m-2.5-2.5h5',
  file: 'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8m-8 4h6',
}
const icon = (name, w = 18) =>
  `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${iconPaths[name]}"/></svg>`
const edition = 'Counter · v1.1.0-rc.1'
const brand = `<div class="brand" title="${edition}"><svg viewBox="0 0 36 36" width="28" height="28" fill="#ff7529" aria-hidden="true"><path d="M18 1.8 35 10.5 18 19.2 1 10.5zM1 18l4.8-2.45L18 21.8l12.2-6.25L35 18l-17 8.7zM1 25.5l4.8-2.45L18 29.3l12.2-6.25L35 25.5l-17 8.7z"/></svg>Counter</div>`
const art = `<figure class="login-chart"><figcaption class="between">Cobrança por geração <small>Exemplo</small></figcaption><svg viewBox="0 0 440 174" role="img" aria-label="Exemplo. A cobrança sobe de 1.200 para 2.500 tokens e volta a 1.200 na versão final.">
<defs><linearGradient id="peak" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ff7529" stop-opacity=".4"/><stop offset="1" stop-color="#ff7529" stop-opacity="0"/></linearGradient></defs>
<path stroke="#444" stroke-dasharray="4 4" d="M10 42H430M10 89H430M10 136H430"/>
<path fill="url(#peak)" d="M174 136L254 42L334 136Z"/><path fill="none" stroke="#ff7529" stroke-width="2.5" d="M26 136H174L254 42L334 136H414"/>
<circle cx="254" cy="42" r="5" fill="#ff7529"/><text x="230" y="23" class="accent">2.500</text><text x="15" y="120">1.200</text><text x="375" y="120">1.200</text></svg></figure>`
const h = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const valueText = (v) => (v === null || typeof v === 'number' ? number(v) : canonical(v))
const displayValue = (v) =>
  v !== null && typeof v === 'object'
    ? '<code class="structured-value">' + h(valueText(v)) + '</code>'
    : h(valueText(v))
const deltaText = (v, report) =>
  typeof report.expected === 'number'
    ? difference(v, report.expected)
    : v === null
      ? '—'
      : matches(v, report)
        ? 'Conforme'
        : 'Divergiu'
const contractDetails = (r) =>
  r.contract
    ? `<div><small>Contrato de medição · revisão</small><pre>${h(r.ruleRevision)}</pre><pre>${h(JSON.stringify(r.contract, null, 2))}</pre></div>`
    : ''
const date = (s) => new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
const money = (c) => ((c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const statuses = {
  passed: 'Passou',
  failed: 'Divergiu',
  'failed-base': 'Base divergente',
  'unknown-base': 'Base incerta',
  incomplete: 'Inconclusivo',
  running: 'Em execução',
  waiting: 'Na fila',
  error: 'Erro',
  canceled: 'Cancelado',
  approved: 'Aprovada',
  archived: 'Arquivada',
  draft: 'Em revisão',
  open: 'Aberta',
  resolved: 'Resolvida',
  dismissed: 'Descartada por decisão de produto',
  viewer: 'Leitura',
  editor: 'Editor',
  owner: 'Titular',
}
const tag = (s, cls = '') => {
  const symbol = { good: 'passed', bad: 'bad', warn: 'pending' }[cls]
  return `<span class="tag ${cls}">${symbol ? icon(symbol, 15) : ''}${h(s)}</span>`
}
const status = (s) =>
  tag(
    statuses[s] || s,
    ['passed', 'resolved', 'approved'].includes(s)
      ? 'good'
      : ['failed', 'failed-base', 'error', 'open'].includes(s)
        ? 'bad'
        : ['waiting', 'draft', 'running', 'incomplete', 'unknown-base'].includes(s)
          ? 'warn'
          : '',
  )
const runStatus = (s) =>
  s.status === 'failed-base' && s.finalPassed
    ? tag('Base divergente · final passou', 'warn')
    : status(s.status)
const btn = (k, t, cls = '', id = '', ic = '') =>
  `<button type="button" class="btn ${cls}" data-act="${k}" data-id="${h(id)}">${ic ? icon(ic, 16) : ''}${h(t)}</button>`
const link = (k, t, id = '') =>
  `<button type="button" class="link" data-act="${k}" data-id="${h(id)}">${h(t)}</button>`
const field = (n, l, v = '', type = 'text', attrs = 'required') =>
  `<label>${h(l)}<input type="${type}" name="${n}" value="${h(v)}" ${attrs}></label>`
const area = (n, l, v = '', rows = 4, req = true) =>
  `<label>${h(l)}<textarea name="${n}" rows="${rows}" class="${['diff', 'input', 'heads'].includes(n) ? 'mono' : ''}" ${req ? 'required' : ''}>${h(v)}</textarea></label>`
const opts = (arr, value) =>
  arr.map(([id, t]) => `<option value="${h(id)}" ${id === value ? 'selected' : ''}>${h(t)}</option>`).join('')
const select = (n, l, arr, v) => `<label>${l}<select name="${n}">${opts(arr, v)}</select></label>`
const tick = (n, t, on) =>
  `<label class="tick"><input type="checkbox" name="${n}" ${on ? 'checked' : ''}>${h(t)}</label>`
const note = (t, c = '') => `<div class="note ${c}">${h(t)}</div>`
const row = (main, sub, right = '') =>
  `<div class="between row"><div class="grow"><strong>${main}</strong>${sub ? `<small>${sub}</small>` : ''}</div><div class="flex">${right}</div></div>`
const form = (action, content, label, id = '') =>
  `<form data-action="${action}" data-id="${h(id)}">${content}<p class="form-error" role="alert"></p><button class="btn" type="submit">${label}</button></form>`
const table = (heads, rows) =>
  `<div class="table"><table><thead><tr>${heads.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map((c) => '<tr>' + c.map((x, i) => `<td data-label="${h(heads[i])}">${x}</td>`).join('') + '</tr>').join('')}</tbody></table></div>`
const empty = (ic, title, sub, action = '') =>
  `<div class="empty"><span class="ico">${icon(ic, 26)}</span><h3>${title}</h3><p>${sub}</p>${action}</div>`
const card = (title, body, act = '') =>
  `<section class="card stack"><div class="between"><h2>${title}</h2>${act}</div><div>${body}</div></section>`
const stat = (t, num, sub) =>
  `<section class="card stat"><small>${t}</small><strong>${num}</strong><small>${sub}</small></section>`
const statGrid = (arr) => '<div class="stats">' + arr.map((v) => stat(...v)).join('') + '</div>'
const pages = {
  inicio: ['home', 'Visão geral'],
  execucoes: ['runs', 'Execuções'],
  regras: ['rules', 'Regras'],
  laboratorio: ['lab', 'Laboratório'],
  auditoria: ['review', 'Auditoria'],
  fila: ['jobs', 'Executor'],
  agentes: ['agent', 'Agentes e custos'],
  integracoes: ['settings', 'Integrações'],
  equipe: ['team', 'Equipe'],
  planos: ['bill', 'Planos'],
}
const detail = () => location.hash.match(/^#(execucoes|laboratorio)\/([a-f0-9]{24})\/([a-f0-9]{24})$/)
const section = () =>
  detail()?.[1] || (Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'inicio')
const checkoutReturn = section() === 'planos' && new URLSearchParams(location.search).get('checkout')
if (checkoutReturn) history.replaceState(null, '', '/#planos')
const selectedPanels = new Map()
let session,
  data,
  p,
  ws = '',
  pid = '',
  write = false,
  owner = false,
  offset = 0,
  confirmation,
  timer,
  activeRun,
  unmountLab,
  selectedRule,
  historyRows = [],
  resultFilter = '',
  sourceFilter = ''
function flash(t, error = false) {
  const toast = el('toast')
  toast.hidden = false
  toast.textContent = t
  toast.className = error ? 'error' : ''
  clearTimeout(timer)
  timer = setTimeout(() => (toast.hidden = true), 5000)
}
function modal(t, body, wide = false) {
  dlg.className = wide ? 'wide' : ''
  dlg.innerHTML = `<div class="stack"><div class="between"><h2 id="modal-title">${h(t)}</h2><button type="button" aria-label="Fechar" class="icon-btn" data-act="close">${icon('x')}</button></div>${body}<p id="modal-error" role="alert" class="form-error"></p></div>`
  if (!dlg.open) dlg.showModal()
  else dlg.querySelector('[data-act="close"]').focus()
}
async function api(path, obj, signal) {
  const r = await fetch('/api/' + path, {
    signal,
    method: obj ? 'POST' : 'GET',
    headers: {
      'x-counter': '1',
      'content-type': 'application/json',
      ...(ws ? { 'x-workspace': ws } : {}),
    },
    body: obj ? JSON.stringify(obj) : undefined,
  })
  const result = await r.json()
  signal?.throwIfAborted()
  if (!r.ok) {
    if (r.status === 401 && !['login', 'signup', 'password'].includes(path)) {
      dlg.close()
      ws = ''
      pid = ''
      access(false)
    }
    throw Error(result.error || 'Serviço indisponível.')
  }
  return result
}
function access(create) {
  stopConfirmation()
  unmountLab?.()
  activeRun = null
  data = null
  const first = session?.setup
  create = create || first
  const auth =
    first && !session.configured
      ? note(
          'O servidor aguarda SETUP_CODE com pelo menos 16 caracteres. Configure a variável e reinicie o aplicativo.',
          'warn',
        )
      : form(
          create ? 'signup' : 'login',
          field(
            'name',
            'Usuário',
            '',
            'text',
            'required minlength="3" maxlength="40" autocomplete="username"',
          ) +
            field(
              'password',
              'Senha',
              '',
              'password',
              'required minlength="12" maxlength="160" autocomplete="' +
                (create ? 'new' : 'current') +
                '-password"',
            ) +
            (first
              ? field('code', 'Código de configuração', '', 'password')
              : create
                ? field(
                    'invite',
                    'Código de convite' + (session.open ? ' (opcional)' : ''),
                    '',
                    'text',
                    session.open ? '' : 'required',
                  )
                : ''),
          first ? 'Configurar meu espaço' : create ? 'Criar conta' : 'Entrar',
        )
  app.innerHTML = `<div class="access"><section class="hero">${brand}<article><h1>A entrega passou.<br><span>E o caminho até lá?</span></h1><p>Teste as mudanças em conjunto e descubra a menor combinação que quebra uma regra.</p>${art}</article><div class="between hero-foot"><span>${edition}</span><a class="flex" href="/lab">Explorar demonstração ${icon('arrow', 16)}</a></div></section><section class="access-right"><div class="entry"><div><h2>${first ? 'Primeiro acesso' : create ? 'Crie sua conta' : 'Entre no seu espaço'}</h2><p>${first ? 'A primeira conta administra o espaço inicial.' : create ? 'Use sua identificação pessoal e uma senha com 12 ou mais caracteres.' : 'Acesse seus projetos, regras e relatórios.'}</p></div>${auth}${first ? '' : link(create ? 'login' : 'signup', create ? 'Já tenho uma conta' : session.open ? 'Criar uma conta' : 'Recebi um convite')}</div></section></div>`
}
async function boot() {
  session = await api('session')
  if (!session.name) return access(false)
  ws = session.workspace
  pid = detail()?.[2] || ''
  try {
    await refresh()
  } catch (e) {
    if (!detail() || !ws) throw e
    history.replaceState(null, '', '#execucoes')
    pid = ''
    await refresh()
    flash('Não foi possível abrir esta execução neste espaço.', true)
  }
}
async function refresh() {
  const current = await api('state' + (pid ? '?p=' + encodeURIComponent(pid) : ''))
  if (p?.id !== current.current?.id || ws !== data?.workspace.id) {
    selectedPanels.clear()
    resultFilter = sourceFilter = ''
    selectedRule = null
  }
  historyRows = current.runs || []
  if (current.current) {
    current.findingsPage = { ...current.findingsPage, kind: 'findings', trail: [''] }
    current.jobsPage = { ...current.jobsPage, kind: 'jobs', trail: [''] }
  }
  data = current
  p = data.current
  pid = p?.id || ''
  ws = data.workspace.id
  owner = data.role === 'owner'
  write = data.role !== 'viewer'
  offset = 0
  draw()
}
const actionNew = () => (owner ? btn('project', 'Novo projeto', '', '', 'new') : '')
const groups = [
  ['Projeto', ['inicio', 'execucoes', 'regras', 'laboratorio']],
  ['Operação', ['auditoria', 'fila', 'agentes', 'integracoes']],
  ['Espaço', ['equipe', 'planos']],
]
const navigation = (tab) =>
  groups
    .map(
      ([name, ids]) =>
        `<section><h2>${name}</h2>${ids.map((id) => `<a href="#${id}" ${id === tab ? 'aria-current="page"' : ''}>${icon(pages[id][0])}${pages[id][1]}</a>`).join('')}</section>`,
    )
    .join('')
function draw() {
  if (!data) return
  if (detail() && detail()[2] !== pid) history.replaceState(null, '', '#' + section())
  app.classList.remove('menu-open')
  watchCheckout()
  unmountLab?.()
  unmountLab = null
  const tab = section(),
    plan = data.plans[data.workspace.plan]
  app.innerHTML = `<div class="shell">
    <aside class="sidebar" id="sidebar">
      ${brand}
      <nav aria-label="Navegação do Counter">${navigation(tab)}</nav>
      <a class="balance" href="#planos"><div class="between"><span>Plano <strong>${h(plan.name)}</strong></span><small>${h(data.month)}</small></div>
      <progress max="${plan.runs}" value="${data.usage}" aria-label="Análises mensais"></progress><small>${number(data.usage)} de ${number(plan.runs)} análises</small></a>
    </aside>
    <div class="veil" data-act="menu"></div>
    <section class="body">
      <header class="top">
        <button type="button" class="icon-btn mobile-menu" data-act="menu" aria-expanded="false" aria-controls="sidebar" aria-label="Menu">${icon('menu', 22)}</button>
        ${brand}
        <div class="picker space"><span class="space-icon">${h(data.workspace.name.slice(0, 1).toUpperCase())}</span>
        <select aria-label="Espaço" id="workspace">${opts(
          data.spaces.map((x) => [x.workspace, x.label]),
          ws,
        )}</select></div>
        <div class="picker">${icon('box', 17)}<select id="project" aria-label="Projeto">${
          p
            ? opts(
                data.projects.map((x) => [x.id, x.name]),
                pid,
              )
            : '<option>Sem projeto</option>'
        }</select>
        ${owner ? `<button class="icon-btn" data-act="project" aria-label="Novo projeto" title="Novo projeto">${icon('new')}</button>` : ''}</div>
        <div class="tools">
          <button class="quick-find" data-act="search" aria-label="Buscar telas e regras">${icon('search', 16)}<span>Buscar</span><kbd>/</kbd></button>
          <button class="icon-btn" data-act="refresh" aria-label="Atualizar" title="Atualizar">${icon('sync')}</button>
          <button class="avatar" data-act="account" aria-label="Conta de ${h(data.username)}">${h(data.username.slice(0, 1).toUpperCase())}</button>
          <button class="icon-btn signout" data-act="logout" aria-label="Sair" title="Sair">${icon('exit')}</button>
        </div>
      </header><div class="content" id="view" tabindex="-1"></div>
    </section></div>`
  const view = el('view')
  if (tab === 'laboratorio') {
    view.innerHTML = '<p role="status">Abrindo o laboratório…</p>'
    openLab(view).catch((e) => {
      if (view.isConnected)
        view.innerHTML = empty(
          'lab',
          'Laboratório indisponível',
          h(e.message),
          '<a class="link" href="/lab">Abrir demonstração</a>',
        )
    })
    return
  }
  if (!p && !['equipe', 'planos'].includes(tab)) {
    view.innerHTML = `<article class="welcome stack">${icon('box', 32)}<h1>Seu primeiro projeto</h1>
      <p>Escolha uma regra que deve continuar valendo depois de cada entrega.</p>
      ${row('Crie um projeto', owner ? 'Dê um nome ao projeto. Você poderá configurar a branch de referência em Integrações.' : 'Peça ao titular do espaço para criar um projeto.')}
      ${row('Descreva uma regra', 'Defina a entrada e o valor esperado. O titular aprova a regra.')}
      ${row('Faça a primeira medição', 'Importe um relatório ou conecte o executor.')}
      <div class="flex">${actionNew()}<a class="btn alt" href="#laboratorio">${icon('lab')}Testar exemplo</a></div></article>`
    return
  }
  const [subtitle, body, actions] = {
    inicio: overview,
    execucoes: runs,
    regras: rules,
    auditoria: reviews,
    fila: jobs,
    agentes: metrics,
    integracoes: settings,
    equipe: team,
    planos: billing,
  }[tab]()
  view.innerHTML = `<section class="between title"><div><h1>${pages[tab][1]}</h1>${subtitle ? `<p>${subtitle}</p>` : ''}</div><div class="flex">${actions || ''}</div></section><div class="stack">${body}</div>`
  if (tab === 'inicio' && data.runs.length) loadLatest(el('latest'), data.runs[0])
  if (tab === 'execucoes' && detail() && !dlg.open) openDetail()
}
function menu(open) {
  const toggle = app.querySelector('button[data-act="menu"]')
  if (!toggle) return
  app.classList.toggle('menu-open', open)
  toggle.setAttribute('aria-expanded', String(open))
  if (open) el('sidebar').querySelector('[aria-current]')?.focus()
  else toggle.focus()
}
function search() {
  const items = Object.keys(pages).map(
    (k) => `<a class="row" href="#${k}">${icon(pages[k][0])}${pages[k][1]}</a>`,
  )
  for (const rule of data.rules || [])
    items.push(`<a class="row" data-rule="${h(rule.id)}" href="#regras">${icon('rules')}${h(rule.name)}</a>`)
  modal(
    'Buscar no Counter',
    `<input id="lookup" type="search" autocomplete="off" aria-label="Tela ou regra" placeholder="Tela ou regra"><div id="matches">${items.join('')}</div><p id="no-matches" hidden>Nenhuma tela ou regra encontrada.</p>`,
  )
  const normalize = (s) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
  el('lookup').oninput = () => {
    const value = normalize(el('lookup').value.trim())
    for (const x of el('matches').children) x.hidden = !normalize(x.textContent).includes(value)
    el('no-matches').hidden = !!el('matches').querySelector('a:not([hidden])')
  }
  el('lookup').focus()
}
const runRequest = (id) => api('run?p=' + encodeURIComponent(pid) + '&id=' + encodeURIComponent(id))
async function openLab(view) {
  const route = detail()
  const [html, examples, run] = await Promise.all([
    fetch('/lab').then((r) => r.text()),
    fetch('/demo.json').then((r) => r.json()),
    route && route[2] === pid ? runRequest(route[3]) : null,
  ])
  if (!view.isConnected) return
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const panel = doc.querySelector('.laboratory')
  if (!panel) throw Error('O conteúdo do laboratório não está disponível.')
  view.replaceChildren(panel)
  unmountLab = mountLab(panel, examples, run?.report)
}
function segments(group, options, selected) {
  return `<div class="segments" role="group" aria-label="${h(group)}">${options
    .map(
      ([id, label]) =>
        `<button type="button" data-group="${h(group)}" data-value="${h(id)}" aria-pressed="${id === selected}">${h(label)}</button>`,
    )
    .join('')}</div>`
}
function panels(items) {
  const current = selectedPanels.get(section()) || items[0][0]
  return `<div class="panels stack">${segments('Seção', items, current)}${items.map(([id, , content]) => `<div data-panel="${id}"${id === current ? '' : ' hidden'}>${content}</div>`).join('')}</div>`
}
const addRun = () => (write ? btn('import', 'Importar relatório', 'alt', '', 'file') : '')
const addRule = () => (write ? btn('rule', 'Nova regra', '', '', 'new') : '')
const originLabel = (r) => (r.source === 'worker' ? 'Executor' : 'Importado')
const recent = (list) =>
  list.length
    ? table(
        ['Regra', 'Resultado', 'Passaram', 'Origem', 'Data', ''],
        list.map((r) => [
          `<strong>${h(r.title)}${r.pr ? ' · #' + h(r.pr) : ''}</strong>`,
          runStatus(r.summary),
          `<code>${r.summary.passed} / ${r.summary.count}</code>`,
          `<span class="origin">${icon(r.source === 'worker' ? 'jobs' : 'file', 15)}${originLabel(r)}</span>`,
          date(r.at),
          link('run', 'Detalhes', r.id),
        ]),
      )
    : empty(
        'runs',
        'Aguardando a primeira medição',
        'Importe um relatório da CLI ou conecte o executor.',
        addRun(),
      )
function workerHealth() {
  const seen = data.workerStatus
  if (!p.runner) return ['Sem chave', 'Gere a chave na configuração do executor.']
  if (!seen)
    return ['Aguardando conexão', 'Confira a máquina com npm run worker -- --check e inicie o executor.']
  if (Date.now() - seen.at > 10 * 60000)
    return ['Sem contato recente', 'Último contato em ' + date(seen.at) + '. Confira a máquina e a rede.']
  if (seen.status === 'incompatible')
    return ['Versão incompatível', 'Atualize o executor antes de reservar trabalhos.']
  if (seen.status === 'legacy')
    return [
      'Versão não informada',
      'O executor antigo ainda pode receber trabalhos. Atualize para conferir o protocolo.',
    ]
  return ['Conectado', 'Último contato em ' + date(seen.at) + '.']
}
function guideSteps(active) {
  const [connection, detail] = workerHealth()
  const agent = p.mcp || data.mcpTokens?.some((t) => Date.parse(t.expiresAt) > Date.now())
  const steps = [
    [
      'Aprovar uma regra',
      active ? 'Pronta para medir.' : 'Defina a entrada, o valor esperado e a unidade.',
      'regras',
      active,
    ],
    ['Conectar o executor', detail, 'fila', connection === 'Conectado'],
    [
      'Medir a base e uma mudança',
      'Agende um ensaio com os commits do clone ou importe a matriz da CLI.',
      'execucoes',
      data.historyTotal,
    ],
  ]
  const extra = [
    [
      'GitHub App',
      p.github
        ? p.github.repo + ' · ' + p.base
        : data.config.github
          ? 'Valide o repositório na branch padrão.'
          : 'Configure o App para automatizar PRs.',
      'integracoes',
      p.github,
    ],
    [
      'Brain',
      data.config.brain
        ? 'PostgreSQL com pgvector disponível.'
        : 'Modo local. Configure PostgreSQL com pgvector para usar o Brain.',
      'integracoes',
      data.config.brain,
    ],
    [
      'MCP por projeto',
      agent ? 'Acesso emitido.' : 'O titular pode emitir e revogar tokens em Integrações.',
      'integracoes',
      agent,
    ],
  ]
  const list = (entries) =>
    entries
      .map(([title, desc, path, ready]) =>
        row(h(title), h(desc), `<a class="link" href="#${path}">${ready ? '✓ Conferir' : 'Abrir'}</a>`),
      )
      .join('')
  return (
    list(steps) +
    '<details><summary>Integrações opcionais</summary>' +
    list(extra) +
    '</details>' +
    '<div class="flex"><a class="link" href="#laboratorio">Explorar exemplo sem configurar</a>' +
    (owner && active && p.runner ? btn('schedule', 'Agendar ensaio', 'alt tiny') : '') +
    '</div>'
  )
}
function overview() {
  const { runs, rules } = data
  const active = rules.filter((r) => r.status === 'approved').length
  const last = runs[0]
  const counts = last?.summary
  const failed = counts ? counts.count - counts.passed - counts.unknown : 0
  const latest = last
    ? `<section class="latest" aria-label="Última medição"><div class="signal">
    <div class="flex"><span class="sr-only">Última medição</span>${runStatus(last.summary)}${last.summary.finalPassed && last.summary.status !== 'passed' && last.summary.status !== 'failed-base' ? tag('Versão final passou', 'good') : ''}</div>
    <h2>${h(last.title)}</h2>
    <div id="readout" aria-live="polite"><p>Carregando valores…</p></div>
    <div class="flex investigation">${btn('run', last.summary.status === 'passed' ? 'Ver medição' : 'Investigar', '', last.id, 'search')}
    <small>${failed ? `${failed} de ${counts.count} com divergência` : `${counts.passed} de ${counts.count} passaram`}${counts.unknown ? ' · ' + counts.unknown + ' inconclusiva' + (counts.unknown > 1 ? 's' : '') : ''}</small></div>
    </div><div id="latest"><p>Calculando a sequência…</p></div></section>`
    : card('Primeiros passos', guideSteps(active))
  const stats = [
    ['execucoes', 'Execuções', data.historyTotal, 'Histórico do projeto'],
    ['regras', 'Regras aprovadas', active, 'Em uso no executor'],
    ['execucoes', 'Regressões abertas', data.openTotal, 'Em todo o projeto'],
    ['fila', 'Trabalhos pendentes', data.queueTotal, number(data.jobsPage.total) + ' ensaios no projeto'],
  ]
  return [
    '',
    latest +
      `<div class="stats shortcuts">${stats.map(([k, t, v, sub]) => `<a class="stat" href="#${k}"><span>${icon(pages[k][0], 16)}${t}</span><strong>${number(v)}</strong><small>${sub}</small></a>`).join('')}</div>` +
      card(
        'Execuções recentes',
        recent(runs.slice(0, 5)),
        '<a class="link" href="#execucoes">Ver histórico</a>',
      ) +
      card(
        'Atividade do espaço',
        activity(data.activity.slice(0, 4)),
        '<a class="link" href="#equipe">Ver equipe</a>',
      ),
    addRun() + (write ? btn('rule', 'Nova regra', 'alt', '', 'new') : ''),
  ]
}
const combination = ({ summary, mask }) => {
  if (summary.minimal.length) return summary.minimal.length === 1 ? 'Combinação mínima' : 'Um dos mínimos'
  if (summary.pending.some((x) => x.mask === mask)) return 'Mínimo pendente'
  if (!mask) return 'Base'
  return mask === summary.count - 1 ? 'Versão final' : 'Combinação'
}
async function loadLatest(target, last) {
  try {
    const run = await runRequest(last.id)
    if (!target.isConnected) return
    const { report } = run
    const sample = measurement(report)
    const { row, mask } = sample
    if (sample.summary.metrics) {
      const m = sample.summary.metrics[mask]
      el('readout').innerHTML = `<div class="big-value"><strong>${profileReading(m)}</strong></div>
        <p>${profileLimit(report)}</p><p class="minimal">${combination(sample)} <code>${code(mask)}</code></p>`
      target.innerHTML = trend(sample, report.expected)
      return
    }
    if (report.contract?.type === 'events') {
      const deviation = sample.summary.deviations.find((d) => d.mask === mask)
      el('readout').innerHTML =
        `<div class="big-value"><strong>${row.value?.events.length ?? '—'}</strong> eventos</div>
        <p>${deviation ? h(eventReasons[deviation.reason]) : row.value ? 'Dentro da política' : 'Captura inconclusiva'}</p>
        <p class="minimal">${combination(sample)} <code>${code(mask)}</code></p>`
      target.innerHTML = trend(sample, report.expected)
      return
    }
    const diff = deltaText(row.value, report)
    el('readout').innerHTML =
      `<div class="big-value"><strong>${displayValue(row.value)}</strong> ${row.value === null ? 'Sem medição' : h(report.unit)}
      ${diff !== '0' && diff !== 'Conforme' && row.value !== null ? `<code class="accent">${diff}</code>` : ''}</div>
      <p>Esperado <b>${displayValue(report.expected)}</b> ${h(report.unit)}</p>
      <p class="minimal">${combination(sample)} <code>${code(mask)}</code></p>`
    target.innerHTML = trend(sample, report.expected)
  } catch {
    if (!target.isConnected) return
    el('readout').textContent = 'Valores indisponíveis. Abra a execução para tentar novamente.'
    target.textContent = last.summary.passed + ' de ' + last.summary.count + ' combinações passaram.'
  }
}
function filteredHistory() {
  if (!historyRows.length) return recent([])
  const matches = historyRows.filter((r) => {
    const status = r.summary.status
    const group =
      status === 'passed' ? 'passed' : ['failed-base', 'failed'].includes(status) ? 'failed' : 'incomplete'
    return (!resultFilter || group === resultFilter) && (!sourceFilter || sourceFilter === r.source)
  })
  return (
    (matches.length ? recent(matches) : note('Nenhuma execução corresponde aos filtros nesta página.')) +
    `<p class="history-caption" role="status">${matches.length} de ${historyRows.length} nesta página · ${number(data.historyTotal)} no histórico</p>`
  )
}
const missingReason = {
  not_selected: 'fora da amostra',
  merge: 'conflito de merge',
  unstable: 'medição instável',
  environment_mismatch: 'ambiente incompatível',
  insufficient_samples: 'amostras insuficientes',
  probe: 'erro no teste',
  unsupported_version: 'versão incompatível',
  contract_mismatch: 'revisão incompatível',
  missing_value: 'valor ausente',
  invalid_output: 'saída inválida',
  output_limit: 'limite de saída excedido',
  timeout: 'tempo esgotado',
}
function pendingText(pending = []) {
  return pending
    .map(
      (x) =>
        'Mínimo pendente · ' +
        code(x.mask) +
        ' · falta ' +
        x.missing.map((m) => code(m.mask) + ' (' + missingReason[m.error] + ')').join(', '),
    )
    .join(' · ')
}
function pager({ next, total, trail }, target) {
  return (
    '<div class="between pagination"><small role="status">' +
    number(total) +
    ' no total · Página ' +
    trail.length +
    '</small><div class="flex">' +
    (trail.length > 1 ? link('pageBack', 'Página anterior', target) : '') +
    (next ? link('pageNext', 'Próxima página', target) : '') +
    '</div></div>'
  )
}
function findingsList() {
  const page = data.findingsPage
  const items = data.analysis
    .map((i) => {
      const open = i.status === 'open'
      const actions =
        !write || !open
          ? ''
          : i.reviewRequired
            ? '<span>Revisar histórico legado</span>'
            : (i.protectedBy
                ? link('resolve', 'Validar correção', i.id)
                : link('protect', 'Proteger caso', i.id)) +
              (owner && !i.incident ? link('dismiss', 'Descartar', i.id) : '') +
              (owner && i.incident ? link('incidentFix', 'Medir correção', i.id) : '')
      const detail = [
        date(i.last),
        i.minimal?.join(', '),
        pendingText(i.pending),
        i.resolution?.reason,
        i.incident && incidentSummary(i.incident),
        i.reopenedFrom && 'Reaberta após o caso ' + i.reopenedFrom.slice(0, 10),
        i.resolution?.incident && 'Correção ' + i.resolution.incident.fixed.slice(0, 12),
      ]
        .filter(Boolean)
        .join(' · ')
      return row(
        h(i.title),
        h(detail),
        status(i.status) +
          link('run', 'Evidência', i.lastRun) +
          (i.resolvedBy ? link('run', 'Prova da correção', i.resolvedBy) : '') +
          actions,
      )
    })
    .join('')
  return (
    '<div class="between"><div class="flex">' +
    (page.kind === 'open'
      ? link('toggleCases', 'Ver todas')
      : link('toggleCases', 'Só abertas (' + number(data.openTotal) + ')')) +
    '</div></div>' +
    (items || '<p>Nenhuma regressão neste filtro.</p>') +
    pager(page, 'findings')
  )
}
function timingLine(timing) {
  if (!timing) return ''
  const metrics = [
    ['waitMs', 'Espera inicial'],
    ['selectMs', 'Consulta da fila'],
    ['gitMs', 'Preparação'],
    ['probeMs', 'Medição'],
    ['publishMs', 'Publicação'],
  ]
  const values = metrics
    .filter(([key]) => Number.isFinite(timing[key]))
    .map(([key, label]) => label + ' ' + number(timing[key]) + ' ms')
  if (timing.cacheHits || timing.cacheMisses)
    values.push(
      'Preparações reutilizadas ' +
        (timing.cacheHits || 0) +
        ' de ' +
        ((timing.cacheHits || 0) + (timing.cacheMisses || 0)),
    )
  return values.length ? '<br>' + values.join(' · ') : ''
}
function deliveryEvidence(result) {
  const actions = {
    read: 'Leitura',
    write: 'Escrita',
    unavailable: 'Indisponível',
    lost_ack: 'Confirmação perdida',
  }
  const effects = {
    fresh: 'Novo',
    seen: 'Já recebido',
    applied: 'Aplicado',
    ignored: 'Ignorado',
    retry: 'Repetir',
  }
  function timeline(title, replay) {
    const rows = replay.sequence.map((event, i) => [
      (replay.firstDivergence?.step === i + 1 ? tag('Divergência', 'warn') + ' ' : '') + (i + 1),
      '+' + event.atMs + ' ms',
      'E' + event.delivery + ' · cópia ' + event.copy + ' · tentativa ' + event.attempt,
      (event.service === 'ledger' ? 'Lançamento' : 'Webhook') +
        ' · ' +
        h(event.target) +
        ' · v' +
        event.version,
      actions[event.action] + (event.barrier ? ' · ' + h(event.barrier) : ''),
      effects[event.effect],
    ])
    return (
      '<details><summary>' +
      title +
      ' · ' +
      rows.length +
      ' etapas</summary>' +
      table(['Etapa', 'Tempo virtual', 'Entrega', 'Serviço', 'Ação', 'Efeito'], rows) +
      '</details>'
    )
  }
  let detail = '<p>Semente ' + result.seed + '</p>'
  if (!result.sequence) return detail
  const writing = { always: 'incondicional', check: 'verificação prévia', atomic: 'chave atômica' }
  const ordering = { arrival: 'ordem de chegada', version: 'versão crescente' }
  detail +=
    '<p>Escrita · ' +
    writing[result.policy.write] +
    ' · Webhook por ' +
    ordering[result.policy.webhook] +
    '</p>'
  const divergence = result.firstDivergence
  if (divergence) {
    const reason = divergence.reason === 'duplicate_write' ? 'Escrita duplicada' : 'Webhook antigo aplicado'
    detail += note(
      'Primeira divergência · ' +
        reason +
        ' · etapa ' +
        divergence.step +
        ' · +' +
        divergence.atMs +
        ' ms · esperado ' +
        effects[divergence.expectedEffect] +
        ' · observado ' +
        effects[divergence.actualEffect],
      'warn',
    )
  }
  detail += timeline('Sequência original', result)
  if (result.reduction) {
    const shorter = result.reduction.sequence.length < result.sequence.length
    detail += timeline(shorter ? 'Sequência reduzida' : 'Sequência sem etapas removíveis', result.reduction)
  }
  return detail
}
function incidentSummary(item) {
  return [
    incidentNames[item.provider],
    'Versão ' + item.revision.slice(0, 12),
    (item.deploy === item.broken ? 'Deploy ' : 'Falha em ') + item.broken.slice(0, 12),
    'Tempo até a reprodução · ' + number(item.elapsedMs) + ' ms',
    ...(item.originalSteps ? [item.confirmedSteps + ' de ' + item.originalSteps + ' operações no caso'] : []),
    retention(item.expiresAt),
  ].join(' · ')
}
function retention(expiresAt) {
  return (Date.parse(expiresAt) > Date.now() ? 'Expira em ' : 'Fonte expirada em ') + date(expiresAt)
}
function incidentProposal(job) {
  const { replay, replayResult } = job
  const reason = replayResult.firstDivergence?.reason
  const cause = reason === 'duplicate_write' ? 'Escrita duplicada' : reason ? 'Webhook antigo aplicado' : job.note
  const summary = [
    cause,
    'Versão ' + replay.revision.slice(0, 12),
    retention(replay.expiresAt),
  ].join(' · ')
  return modal(
    'Proteger incidente',
    form(
      'incident-rule',
      note(summary) +
        field(
          'broken',
          'SHA completo do commit com defeito',
          replay.deploy || '',
          'text',
          replay.deploy ? 'required readonly' : 'required pattern="[a-f0-9]{40}|[a-f0-9]{64}"',
        ) +
        hidden('jobId', job.id) +
        hidden('revision', replay.revision) +
        note(
          'O rascunho guarda o caso sem valores privados. Revise o adaptador e a entrada antes de aprovar. A fonte precisa estar disponível até a comprovação da correção.',
        ),
      'Criar rascunho',
    ),
  )
}
function replayRow(job) {
  const source = job.replay
  const result = job.replayResult
  const linked = data.rules.find((r) => r.incident?.jobId === job.id)
  const confirmed = job.status === 'failed' && result?.repetitions === 2
  const protect = owner && confirmed && !linked && Date.parse(source.expiresAt) > Date.now()
  const summary = [
    date(job.at),
    'Incidente ' + source.incident.slice(0, 10),
    'Versão ' + source.revision.slice(0, 12),
    source.deploy && 'Deploy ' + source.deploy.slice(0, 12),
    result && result.repetitions + ' repetições',
    confirmed && 'Tempo até a reprodução · ' + number(Math.max(0, Date.parse(job.finished) - Date.parse(source.clock))) + ' ms',
    retention(source.expiresAt),
  ]
    .filter(Boolean)
    .join(' · ')
  const ops = { add: 'criar', drop: 'remover', rename: 'renomear', set: 'atualizar' }
  let detail = result?.format === 'counter/deliveries/1' ? deliveryEvidence(result) : ''
  if (result?.changes) {
    const count = result.restored.length
    const rows = result.changes.map((steps, i) => {
      const label = i < count ? 'Ida ' + (i + 1) : 'Volta ' + (2 * count - i)
      const changes = steps.map(
        (s) => ops[s.op] + ' ' + s.table + '.' + s.column + (s.to ? ' → ' + s.to : ''),
      )
      const restored = i < count ? '' : result.restored[i - count] ? ' · restaurado' : ' · perda detectada'
      return (
        '<li>' +
        h(
          label +
            ' · ' +
            (changes.join(', ') || 'sem operação') +
            ' · linhas alteradas ' +
            result.changed[i] +
            restored,
        ) +
        '</li>'
      )
    })
    detail = '<details><summary>Diferenças por migração</summary><ol>' + rows.join('') + '</ol></details>'
  }
  return row(
    'Reprodução ' + h(job.id.slice(0, 8)),
    h(summary) + '<br>' + h(job.note || 'Aguardando o executor com CP_REPLAY=1.') + detail,
    status(job.status) +
      (linked ? link('incidentDetail', 'Ver regra', linked.id) : '') +
      (protect ? link('incidentRule', 'Proteger incidente', job.id) : '') +
      (owner && ['waiting', 'running'].includes(job.status) ? link('cancel', 'Cancelar', job.id) : ''),
  )
}
function queueList() {
  const items = data.jobs
    .map((j) => {
      if (j.replay) return replayRow(j)
      return row(
        'Ensaio ' + h(j.id.slice(0, 8)) + ' · ' + j.rules.length + ' regra(s)',
        date(j.at) +
          ' · ' +
          j.heads.map((x) => (x.pr ? '#' + x.pr : (x.members ? 'Fila · ' : '') + h(x.sha.slice(0, 7)))).join(' + ') +
          (j.coverage
            ? '<br>' +
              h(coverageModes[j.coverage.mode]) +
              ' · ' +
              j.coverage.estimate.initial +
              ' avaliações iniciais de ' +
              j.coverage.estimate.exhaustive
            : '') +
          (j.progress
            ? '<br>' + j.progress.completed + ' de ' + j.progress.total + ' estados concluídos'
            : '') +
          timingLine(j.timing) +
          (j.note ? '<br><span class="check-note">' + h(j.note) + '</span>' : ''),
        (j.invalidated
          ? tag('Desatualizado', 'warn')
          : !j.checks?.group && j.checks?.policy?.checkScope === 'individual' && j.status === 'passed'
            ? tag('PR individual aprovado', 'good')
            : status(j.status)) +
          (j.runs?.length ? link('run', 'Ver ensaio', j.highlight || j.runs[0]) : '') +
          (owner && ['running', 'waiting'].includes(j.status) ? link('cancel', 'Cancelar', j.id) : ''),
      )
    })
    .join('')
  return (items || '<p>Nenhum trabalho na fila.</p>') + pager(data.jobsPage, 'jobs')
}
function turnPage(page, action) {
  if (action === 'pageNext') return [...page.trail, page.next]
  if (action === 'pageBack') return page.trail.slice(0, -1)
  return ['']
}
async function browse(target, action) {
  const box = el(target)
  const list = target === 'jobs' ? 'jobs' : 'analysis'
  const pageKey = target + 'Page'
  const page = data[pageKey]
  const kind = action === 'toggleCases' ? (page.kind === 'open' ? 'findings' : 'open') : page.kind
  const trail = turnPage(page, action)
  const { items, ...info } = await api(kind + '?p=' + pid + '&cursor=' + encodeURIComponent(trail.at(-1)))
  if (!box.isConnected || data[pageKey] !== page) return
  data[list] = items
  data[pageKey] = { ...info, kind, trail }
  box.innerHTML = target === 'jobs' ? queueList() : findingsList()
  box.focus()
}
function runs() {
  const filters =
    segments(
      'Resultado',
      [
        ['', 'Todos'],
        ['failed', 'Divergiu'],
        ['passed', 'Passou'],
        ['incomplete', 'Inconclusivo'],
      ],
      resultFilter,
    ) +
    segments(
      'Origem',
      [
        ['', 'Todas as origens'],
        ['upload', 'Importado'],
        ['worker', 'Executor'],
      ],
      sourceFilter,
    )
  const paging =
    data.historyTotal > 60
      ? `<div class="between">${link('prev', 'Voltar')}${link('more', 'Próxima página')}</div>`
      : ''
  return [
    'Acompanhe falhas, proteja casos e comprove correções.',
    card(
      'Regressões',
      '<div id="findings" tabindex="-1" aria-label="Regressões do projeto">' + findingsList() + '</div>',
    ) +
      card(
        'Histórico',
        `<div class="between filters">${filters}</div><div id="history">${filteredHistory()}</div>${paging}`,
      ),
    addRun(),
  ]
}

function rules() {
  const current =
    data.rules.find((r) => r.id === selectedRule) ||
    data.rules.find((r) => r.status === 'draft') ||
    data.rules[0]
  const list = data.rules
    .map(
      (r) =>
        `<button data-act="selectRule" data-id="${h(r.id)}" aria-pressed="${r === current}"><strong>${h(r.name)}</strong>${status(r.status)}</button>`,
    )
    .join('')
  const content = current
    ? `<div class="master"><div class="item-list" aria-label="Regras">${list}</div><div id="rule-detail">${ruleDetail(current)}</div></div>`
    : card(
        'Memória do projeto',
        empty(
          'rules',
          'Que comportamento precisa ser preservado?',
          'Exemplo — uma geração de 1.200 tokens deve descontar exatamente 1.200, mesmo com eventos parciais.',
          addRule(),
        ),
      )
  return [
    'As regras aprovadas ficam disponíveis para o executor.',
    content,
    (write
      ? btn('discover', 'Analisar testes', 'alt', '', 'search') + btn('generate', 'Gerar com IA', 'alt', '', 'spark')
      : '') + addRule(),
  ]
}
function ruleDetail(r) {
  const actions =
    (owner && r.incident && r.status === 'approved' ? btn('incidentMeasure', 'Medir defeito', '', r.id) : '') +
    (owner && r.status === 'draft' ? btn('approve', 'Aprovar', '', r.id, 'passed') : '') +
    (write ? btn('rule', 'Nova versão', 'alt', r.id) : '') +
    (owner && r.status !== 'archived' ? link('archive', 'Arquivar', r.id) : '')
  return `<section class="card stack">
    <div class="between"><h2>${h(r.name)}</h2>${status(r.status)}</div>
    <p>${h(r.description || 'Sem descrição')}</p>
    ${r.incident ? note(incidentSummary(r.incident)) : ''}
    <div class="between"><small>${h(r.author)} · ${date(r.created)} ${h(r.source)}</small>${r.reviewer ? tag('Revisão · ' + r.reviewer) : ''}</div>
    <div><h3>Entrada JSON</h3><pre>${h(JSON.stringify(r.input, null, 2))}</pre></div>
    <div><small>Valor esperado</small><h3>${displayValue(r.expected)} ${h(r.unit)}</h3></div>
    ${r.discovery ? originDetails(r.discovery) : ''}
    ${contractDetails(r)}
    ${r.suggestion ? note(r.suggestion) : ''}
    ${r.usage ? `<small>${h(r.usage.model)} · ${r.usage.inputTokens} tokens de entrada · ${r.usage.outputTokens} de saída</small>` : ''}
    ${r.supersedes ? '<small>Revisão de ' + h(r.supersedes) + '</small>' : ''}
    ${r.status === 'draft' ? note('O titular deve conferir a entrada, a justificativa e o valor esperado antes de aprovar. As propostas da IA também passam por revisão.') : ''}
    <div class="flex">${actions}</div></section>`
}
const impactKinds = {
  file: 'Arquivo',
  test: 'Teste',
  migration: 'Migração',
  symbol: 'Símbolo',
  import: 'Import',
  dynamic: 'Referência dinâmica',
  event: 'Evento',
  route: 'Rota',
  table: 'Tabela',
  rule: 'Regra aprovada',
}
const impactReasons = {
  symbol: 'Declara',
  import: 'Importa',
  lazy: 'Carrega dinamicamente',
  importedBy: 'Importado por',
  lazyBy: 'Carregado dinamicamente por',
  dynamic: 'Destino desconhecido',
  route: 'Registra a rota',
  request: 'Solicita a rota',
  emit: 'Publica o evento',
  listen: 'Escuta o evento',
  table: 'Menciona a tabela',
  testedBy: 'Vinculada pelo teste',
  observes: 'Evento com o mesmo nome na regra',
}
const impactResolutions = {
  ambiguous: 'Mais de um destino possível',
  substitution: 'Possível origem TypeScript para a extensão declarada',
}
function impactPath(path, start, open) {
  const end = path.steps.at(-1)
  const title = (step) =>
    step.kind === 'dynamic'
      ? { import: 'Import', route: 'Rota', event: 'Evento', table: 'Tabela' }[step.label]
      : step.label
  return `<details class="impact-path" ${open ? 'open' : ''}>
    <summary><div><strong>${h(title(end))}</strong><small>${h(impactKinds[end.kind])} · ${path.steps.length === 1 ? '1 etapa' : path.steps.length + ' etapas'}</small></div>
    ${path.uncertain ? tag('Incerto', 'warn') : tag('Estático')}</summary>
    <ol><li><small>Origem</small><code>${h(start)}</code></li>
    ${path.steps
      .map(
        (step) => `<li>
    <small>${h(impactReasons[step.relation])}${step.uncertain ? ' · conferir vínculo' : ''}</small>
    <strong>${h(title(step))}</strong>
    ${step.resolution ? `<small>${h(impactResolutions[step.resolution])} · <code>${h(step.specifier)}</code></small>` : ''}
    <small>${step.ruleId ? 'Regra ' + h(step.ruleId) + ' · revisão ' + h(step.ruleRevision.slice(0, 12)) : h(step.at) + ' · linha ' + step.line}</small>
    </li>`,
      )
      .join('')}</ol></details>`
}
function memoryItem({ name, kind, ruleRevision, source, evidence: e }) {
  const causes = {
    duplicate_write: 'Escrita duplicada',
    stale_webhook: 'Webhook fora de ordem',
    missing_column: 'Coluna ausente',
    mismatch: 'Valores divergentes',
    irreversible: 'Reversão com perda',
  }
  const fact = kind === 'fact'
  const scope = source.file + ' · ' + source.sha.slice(0, 12)
  const relation = source.commit
    ? 'Arquivo alterado em ' + source.commit.slice(0, 12)
    : source.steps.map((step) => impactReasons[step.relation] + ' · ' + step.at).join(' → ')
  const status = { open: 'Regressão aberta', resolved: 'Correção registrada', passed: 'Medição aprovada' }
  const origin = (reading, title) =>
    reading
      ? `<a href="${h(reading.reviewPath)}">${title} · ${reading.source === 'worker' ? 'Executor' : 'Importação'} · ${h(reading.runId.slice(0, 8))}</a>`
      : ''
  const proof = e
    ? `<small>${status[e.status]} · ${date(e.observedAt)}${e.validUntil ? ' · ' + retention(e.validUntil) : ''}</small>
       ${e.incident ? `<strong>${h(causes[e.cause])}</strong><small>Fonte · ${h(incidentNames[e.incident.provider])} · ${h(e.incident.revision.slice(0, 12))}</small>` : ''}
       <div class="flex">${origin(e.failure, 'Falha')}${origin(e.proof, e.failure ? 'Correção' : 'Medição')}</div>
       ${e.decisions.map((d) => `<small>Decisão ${h(d.decisionId.slice(0, 8))} · revisão ${d.revision}</small><p>${h(d.text)}</p>`).join('')}`
    : '<small>Sem medição válida para este vínculo.</small>'
  return `<article class="impact-meta">
    <div class="between"><strong>${h(name)}</strong>${tag(fact ? 'Fato verificado' : 'Hipótese', fact ? 'good' : 'warn')}</div>
    <small>${h(scope)} · regra ${h(ruleRevision.slice(0, 12))}</small>
    <small>${h(relation)}${source.uncertain ? ' · vínculo incerto' : ''}</small>${proof}
  </article>`
}

async function impactExplorer(initialSha) {
  const project = pid,
    workspace = ws
  const upload = write
    ? `<details id="impact-upload"><summary>Importar índice</summary>
  <p>Na raiz do Counter ou do pacote do executor, leia os commits de um clone local.</p>
  <pre>node scripts/impact.mjs --repo CAMINHO &gt; indice.json</pre>
  <small>Para atualizar, acrescente <code>--base SHA_ANTERIOR</code> antes de <code>&gt;</code>. Confira os caminhos, símbolos e recursos no JSON. Esses metadados ficarão disponíveis no projeto e no MCP.</small>
  ${form('impact', field('index', 'Índice do Git local', '', 'file', 'required accept=".json,application/json"'), 'Importar para o projeto')}</details>`
    : ''
  modal(
    'Impacto por revisão',
    `<p>Parta de um arquivo para localizar testes, regras e integrações. Vínculos incertos precisam de conferência.</p>
    ${upload}<section id="impact-results" class="stack" aria-live="polite"></section>`,
    true,
  )
  const box = el('impact-results')
  const current = () => box.isConnected && dlg.open && pid === project && ws === workspace
  let request
  async function show(sha, file, offset = 0, kind = '') {
    if (!current()) return
    request?.abort()
    request = new AbortController()
    const { signal } = request
    const params = new URLSearchParams({ p: project, offset })
    if (sha) params.set('sha', sha)
    if (file) params.set('file', file)
    if (kind) params.set('kind', kind)
    box.setAttribute('aria-busy', 'true')
    try {
      const result = await api('impact?' + params, undefined, signal)
      if (!current() || signal.aborted) return
      const { revision, revisions, files, changed, removed, paths, total, limit, truncated } = result
      if (!revision) {
        box.innerHTML = note(
          write
            ? 'Importe o primeiro índice para consultar os caminhos.'
            : 'Este projeto ainda não tem uma revisão indexada.',
        )
        if (write) el('impact-upload').open = true
        return
      }
      const menu = revisions.some((r) => r.sha === revision.sha) ? revisions : [revision, ...revisions]
      const choices = menu.map((r) => [r.sha, r.sha.slice(0, 12) + ' · ' + date(r.at)])
      const pathsByName = files.map((path) => [path, (changed.includes(path) ? 'Alterado · ' : '') + path])
      const destinations = [
        ['', 'Todos'],
        ...Object.entries(result.counts).map(([type, count]) => [type, impactKinds[type] + ' · ' + count]),
      ]
      box.innerHTML = `<div class="cols">${select('impactSha', 'Revisão', choices, revision.sha)}
        ${files.length ? select('impactFile', 'Arquivo de origem', pathsByName, result.file) : ''}</div>
        <div class="impact-meta"><code>${h(revision.sha)}</code>
        <small>Índice declarado · ${h(revision.format || 'counter-impact/1')} · ${files.length} arquivos${revision.base ? ' · base ' + h(revision.base.slice(0, 12)) + ' · ' + changed.length + ' novos ou alterados' : ''}</small></div>
        ${removed.length ? `<details><summary>Arquivos removidos · ${removed.length}</summary><small>Selecione um arquivo para consultar o impacto na base anterior.</small><ul>${removed.map((s) => '<li><button type="button" class="link" data-previous-file="' + h(s) + '">' + h(s) + '</button></li>').join('')}</ul></details>` : ''}
        ${files.length ? '<div class="between"><strong id="memory-label">Memória de engenharia</strong><button type="button" class="btn alt tiny" data-memory aria-controls="review-memory">Consultar histórico</button></div><section id="review-memory" aria-labelledby="memory-label" class="stack" aria-live="polite" hidden></section>' : ''}
        <div class="between"><div><h3>${total === 1 ? '1 caminho' : total + ' caminhos'}</h3><small>Até ${result.maxDepth} etapas · regras em vigor</small></div>
        ${destinations.length > 1 ? select('impactKind', 'Filtrar por destino', destinations, kind) : ''}</div>
        ${total ? `<div>${paths.map((path, i) => impactPath(path, result.file, i === 0)).join('')}</div>` : note('Nenhum caminho reconhecido. A análise estática pode omitir dependências.')}
        ${
          offset || truncated
            ? `<div class="between"><button class="btn alt tiny" data-offset="${offset - limit}" ${offset ? '' : 'disabled'}>Anterior</button>
        <small>${offset + 1}–${offset + paths.length} de ${total}</small>
        <button class="btn alt tiny" data-offset="${offset + limit}" ${truncated ? '' : 'disabled'}>Próxima</button></div>`
            : ''
        }`
      box.querySelector('[name=impactSha]').onchange = (e) => show(e.target.value)
      const memory = box.querySelector('[data-memory]')
      if (memory) memory.onclick = async () => {
        const target = el('review-memory')
        const params = new URLSearchParams({ p: project, sha: revision.sha, file: result.file })
        memory.disabled = true
        target.hidden = false
        target.textContent = 'Conferindo as fontes…'
        try {
          const { items, truncated } = await api('memory?' + params, undefined, signal)
          if (signal.aborted || !current()) return
          target.innerHTML = items.length
            ? '<small>Os fatos descrevem medições anteriores. Confira a relação com a mudança atual.</small>' +
              items.map(memoryItem).join('') +
              (truncated ? '<small>Mostrando as cinco primeiras sugestões.</small>' : '')
            : note('Nenhuma regra relacionada a este arquivo.')
          memory.textContent = 'Atualizar histórico'
          for (const a of target.querySelectorAll('a')) a.onclick = () => dlg.close()
        } catch (error) {
          if (!signal.aborted && current()) target.textContent = error.message
        } finally {
          memory.disabled = false
        }
      }
      const fileSelect = box.querySelector('[name=impactFile]')
      if (fileSelect) fileSelect.onchange = (e) => show(revision.sha, e.target.value)
      const kindSelect = box.querySelector('[name=impactKind]')
      if (kindSelect) kindSelect.onchange = (e) => show(revision.sha, result.file, 0, e.target.value)
      for (const button of box.querySelectorAll('[data-offset]'))
        button.onclick = () => show(revision.sha, result.file, Number(button.dataset.offset), kind)
      for (const button of box.querySelectorAll('[data-previous-file]'))
        button.onclick = () => show(revision.base, button.dataset.previousFile)
      if (sha) dlg.scrollTop = 0
    } catch (error) {
      if (current() && !signal.aborted) box.innerHTML = note(h(error.message), 'bad')
    } finally {
      if (!signal.aborted) box.removeAttribute('aria-busy')
    }
  }
  dlg.addEventListener('close', () => request?.abort(), { once: true })
  if (write) {
    const uploadForm = dlg.querySelector('form')
    uploadForm.sendIndex = async () => {
      const file = uploadForm.elements.index.files[0]
      if (!file || file.size > 340001) throw Error('Escolha o índice JSON de até 340 KB.')
      const index = JSON.parse(await file.text())
      if (!['counter-impact/1', 'counter-impact/2'].includes(index?.format) || !Array.isArray(index.files))
        throw Error('Escolha o JSON gerado por scripts/impact.mjs.')
      if (!current()) return
      const saved = await api('impact', { project, index })
      if (!current()) return
      uploadForm.reset()
      el('impact-upload').open = false
      await show(saved.sha)
      if (current()) flash(saved.reused ? 'Esta revisão já estava indexada.' : 'Índice importado.')
    }
  }
  await show(initialSha)
}
function selectionDetails(review) {
  if (!review.selection) return ''
  const { candidates, ranked } = review.selection
  const labels = {
    pinned: 'Fixado pelo titular',
    excluded: 'Excluído pelo titular',
    budget: 'Fora do orçamento',
    base: 'Mesmo commit da base',
    duplicate: 'Commit repetido',
    risk: 'Selecionado',
    available: 'Vaga disponível',
  }
  const rows = candidates.map((c) => [
    '#' + h(c.pr),
    h(labels[c.decision]) +
      (c.uncertain ? ' · vínculo incerto' : '') +
      (c.partial ? ' · lista possivelmente parcial' : ''),
    ...['contracts', 'resources', 'history', 'files'].map((key) => h(c[key] ?? '—')),
  ])
  const reason = review.selectionReason
    ? '<p>Justificativa do titular · ' + h(review.selectionReason) + '</p>'
    : ''
  if (!rows.length) return reason
  const explanation = ranked
    ? '<p>Prioridade, da esquerda para a direita. O menor número de PR desempata. O histórico conta interações mínimas com o alvo nas últimas 60 execuções do projeto.</p>'
    : ''
  return (
    reason +
    '<details><summary>Como o grupo foi escolhido</summary>' +
    explanation +
    table(['PR', 'Decisão', 'Contratos', 'Recursos', 'Histórico', 'Arquivos'], rows) +
    '<small>O traço indica que não foi necessário comparar o risco. Zero indica ausência de sinal nos dados disponíveis.</small></details>'
  )
}
function reviews() {
  const filters = segments(
    'Nível',
    [
      ['', 'Todos'],
      ['high', 'Fortes'],
      ['review', 'Revisar'],
    ],
    '',
  )
  const results = data.reviews
    .map((r) => {
      const alerts = r.findings
        .map(
          (f) =>
            `<div data-finding="${f.level === 'high' ? 'high' : 'review'}">${row(h(f.message), h(f.file) + (f.line ? ' · linha ' + f.line : ''), tag(f.level === 'high' ? 'Forte' : 'Revisar', f.level === 'high' ? 'bad' : 'warn'))}</div>`,
        )
        .join('')
      return card(
        h(r.title),
        `<div class="stack">
     <div class="flex">${tag(r.files + ' arquivos')}${tag(r.tests + ' de teste')}${tag(r.high + ' fortes', r.high ? 'bad' : 'good')}${tag((r.review ?? r.total - r.high) + ' para revisar')}${tag(r.omitted + ' sem diff', (r.blockingOmitted ?? r.omitted) ? 'warn' : '')}</div>
     ${r.blockingOmitted ? note('Cobertura incompleta · ' + r.blockingOmitted + ' pendentes de análise.', 'bad') : ''}
     ${r.scopeDescription ? '<p class="check-note">' + h(r.scopeDescription) + '</p>' : ''}
     ${selectionDetails(r)}
     ${r.heads && !r.group ? '<small>Branches na análise · ' + r.heads.map((x) => '#' + x.pr + ' ' + h(x.agent)).join(' · ') + '</small>' : ''}
     ${alerts ? `<div class="findings">${alerts}<p hidden>Nenhum alerta deste nível na amostra.</p></div>` : '<p>Nenhum sinal detectado no conteúdo examinado.</p>'}
     ${r.total > 40 ? '<p>Mostrando 40 de ' + r.total + ' alertas.</p>' : ''}</div>`,
        `<small>${date(r.at)}</small>`,
      )
    })
    .join('')
  return [
    'Sinais de testes enfraquecidos, desativados ou removidos.',
    results
      ? filters +
        results +
        note(
          'Confira o contexto de cada sinal. A remoção de um recurso ou uma verificação transformada em tabela pode exigir revisão manual.',
        )
      : card(
          'Auditorias',
          empty(
            'review',
            'Nenhuma alteração analisada',
            'Cole a saída de git diff ou vincule um repositório para avaliar cada PR.',
          ),
        ),
    btn('impact', 'Impacto por revisão', 'alt', '', 'agent') +
      (write ? btn('audit', 'Analisar diff', '', '', 'review') : ''),
  ]
}
function jobs() {
  const [connection, detail] = workerHealth()
  const waiting =
    data.oldestWaitMs == null
      ? 'Nenhum trabalho disponível para reserva.'
      : 'Maior espera disponível para reserva · ' + number(data.oldestWaitMs) + ' ms'
  const instructions = `<div class="stack"><div class="flex">${tag(p.runner ? 'Chave emitida' : 'Sem chave', p.runner ? 'good' : 'warn')}${owner ? btn('key', p.runner ? 'Trocar chave' : 'Gerar chave', 'alt tiny') + (p.runner ? btn('revoke', 'Revogar', 'danger tiny') : '') : ''}</div><p>Execute o serviço em uma máquina isolada com um clone de confiança. A chave fica apenas no executor. A pasta do projeto na nuvem não executa código dos PRs.</p><pre>CP_URL=${h(location.origin)}
CP_PROJECT=${h(p.id)}
CP_KEY=&lt;chave privada&gt;
CP_REPO=/srv/meu-projeto
CP_ADAPTER=/srv/adapter.mjs
CP_GITHUB_REPO=${h(p.github?.repo || 'dono/repo')}
CP_AUTHORS=autor-confiavel
CP_FETCH=1</pre><p>Salve as variáveis fora do repositório. Com Docker ativo e a imagem já baixada, use o comando abaixo.</p><pre>npm run worker -- --check
npm run worker</pre><small>O adaptador recebe a entrada como JSON pela entrada padrão e imprime um inteiro. Consulte o exemplo do pacote.</small></div>`
  return [
    'O executor busca trabalhos e devolve os valores medidos.',
    panels([
      [
        'queue',
        'Fila e resultados',
        card(
          'Fila e resultados',
          row('Executor · ' + h(connection), h(detail)) +
            note(waiting) +
            '<div id="jobs" tabindex="-1" aria-label="Ensaios do projeto">' +
            queueList() +
            '</div>',
        ),
      ],
      ['machine', 'Configuração', card('Conectar máquina', instructions)],
    ]),
    owner ? btn('schedule', 'Agendar ensaio', '', '', 'new') : '',
  ]
}
function metrics() {
  const stats = data.metrics,
    maxSpend = stats.reduce((a, b) => Math.max(a, b.spend), 1),
    sum = (k) => stats.reduce((a, b) => a + b[k], 0)
  return [
    'Participação em falhas e gastos registrados por modelo.',
    statGrid([
      ['Testes gerados', sum('generations'), 'Rascunhos de IA'],
      ['Tokens', sum('input') + sum('output'), 'Entrada e saída'],
      ['Desenvolvimento', money(sum('spend')), 'Declarado e estimado'],
      ['Retrabalho', money(sum('repair')), 'Declarado em relatórios'],
    ]) +
      card(
        'Comparar agentes',
        stats.length
          ? table(
              ['Agente ou modelo', 'Ensaios', 'Em falhas mínimas', 'Geração IA', 'Custo', 'Correção'],
              stats.map((x) => [
                h(x.name),
                x.runs,
                x.runs ? x.failures + ' · ' + Math.round((x.failures * 100) / x.runs) + '%' : '—',
                x.generations,
                `<span class="cost-bar"><progress aria-label="Custo em relação ao maior valor" value="${x.spend}" max="${maxSpend}"></progress>${money(x.spend)}</span>`,
                money(x.repair),
              ]),
            )
          : empty(
              'agent',
              'Sem medições de agentes',
              'Importe uma execução com o nome do modelo de cada branch. PRs podem usar a etiqueta agent:nome.',
            ),
      ) +
      note(
        'Participar de uma combinação com falha não comprova responsabilidade. Em importações, o custo é dividido entre os agentes distintos. Tarifas do gerador são estimativas em reais. ' +
          sum('unknown') +
          ' geração(ões) sem tarifa configurada ficaram fora do custo.',
      ),
    '',
  ]
}
function mcpSettings() {
  const envName = 'COUNTER_TOKEN_' + p.id.toUpperCase()
  const config = {
    mcpServers: {
      ['counter-' + p.id]: {
        type: 'http',
        url: location.origin + '/mcp',
        headers: { Authorization: 'Bearer ${env:' + envName + '}' },
      },
    },
  }
  const url =
    '<pre>' +
    h(location.origin) +
    '/mcp</pre>' +
    '<details><summary>Configuração deste projeto</summary><pre>' +
    h(JSON.stringify(config, null, 2)) +
    '</pre><p>Para clientes com substituição de variáveis de ambiente. Guarde o token em ' +
    h(envName) +
    ' fora do repositório. Revogue o acesso nesta página ao desconectar o agente.</p></details>'
  const access = (t) => ({ read: 'Leitura', coordinate: 'Coordenação', handoff: 'Receber caso' })[t.access]
  const tokens = data.mcpTokens
    ?.map((t) =>
      row(
        h(t.agent) + ' ' + tag(access(t)),
        (Date.parse(t.expiresAt) <= Date.now() ? 'Expirou em ' : 'Expira em ') + date(t.expiresAt),
        btn('rotateToken', 'Trocar', 'alt tiny', t.id) + btn('revokeToken', 'Revogar', 'danger tiny', t.id),
      ),
    )
    .join('')
  const agents = !owner
    ? note('O titular gerencia o acesso de agentes.')
    : data.mcpTokens
      ? (tokens || '<p>Nenhum agente conectado a este projeto.</p>') +
        btn('createToken', 'Emitir token de agente', 'alt')
      : note('Para conectar agentes ao Brain, configure PostgreSQL com pgvector.')
  const legacy =
    tag(p.mcp ? 'Chave clássica ativa' : 'Sem chave clássica') +
    (owner
      ? btn('mcpkey', p.mcp ? 'Trocar chave' : 'Gerar chave', 'alt tiny') +
        (p.mcp ? btn('mcprevoke', 'Revogar', 'danger tiny') : '')
      : '')
  return card(
    'MCP · Agentes',
    '<div class="stack"><p>Configure o cliente com Streamable HTTP e um token Bearer por agente.</p>' +
      url +
      agents +
      '<strong>Leitura clássica</strong><p>Consultar regras aprovadas e até 30 regressões abertas, sem acesso ao Brain.</p><div class="flex">' +
      legacy +
      '</div></div>',
  )
}

const coverageModes = {
  exhaustive: 'Exaustiva',
  pairs: 'Pares',
  triples: 'Trios',
  import: 'Importada',
}
function coverageFields() {
  const { mode = 'exhaustive', limit = 32, seed = 0 } = p.coverage || {}
  return (
    '<fieldset><legend>Cobertura de estados</legend>' +
    select(
      'coverageMode',
      'Estratégia',
      [
        ['exhaustive', 'Exaustiva'],
        ['pairs', 'Pares'],
        ['triples', 'Trios'],
      ],
      mode,
    ) +
    '<div class="cols" data-sampling' +
    (mode === 'exhaustive' ? ' hidden' : '') +
    '>' +
    field(
      'coverageLimit',
      'Teto de estados por regra',
      limit,
      'number',
      'required min="8" max="32" step="1"',
    ) +
    field(
      'coverageSeed',
      'Semente de desempate',
      seed,
      'number',
      'required min="0" max="4294967295" step="1"',
    ) +
    '</div><small>Até três mudanças, a matriz é sempre exaustiva. Pares e trios podem deixar lacunas. A cobertura parcial exige nova execução para comprovar a correção.</small></fieldset>'
  )
}
function coverageInput(values) {
  return values.coverageMode === 'exhaustive'
    ? { mode: 'exhaustive' }
    : { mode: values.coverageMode, limit: Number(values.coverageLimit), seed: Number(values.coverageSeed) }
}
function jobInput(values) {
  return {
    project: pid,
    base: values.base,
    ruleId: values.ruleId,
    coverage: coverageInput(values),
    heads: values.heads
      .trim()
      .split(/\n/)
      .map((v) => {
        const [sha, ...name] = v.trim().split(/\s+/)
        return { sha, agent: name.join(' ') }
      }),
  }
}
function estimateJob(f) {
  const output = f.querySelector('[data-estimate]')
  const submit = f.querySelector('[type=submit]')
  let pending, request
  const project = pid,
    workspace = ws
  const update = () => {
    clearTimeout(pending)
    request?.abort()
    const body = jobInput(Object.fromEntries(new FormData(f)))
    submit.disabled = true
    f.estimateId = null
    const valid = [body.base, ...body.heads.map((h) => h.sha)].every((s) =>
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s.trim()),
    )
    output.textContent = valid
      ? 'Calculando a estimativa…'
      : 'Informe a base e os commits completos para estimar a execução.'
    if (!valid) return
    request = new AbortController()
    const { signal } = request
    const current = () => f.isConnected && pid === project && ws === workspace && !signal.aborted
    pending = setTimeout(async () => {
      if (!current()) return
      try {
        const { coverage, estimateId } = await api('job-preview', body, signal)
        if (!current()) return
        const { initial, maximum, exhaustive, maxProbes } = coverage.estimate
        output.textContent =
          coverageModes[coverage.mode] +
          ' · ' +
          initial +
          ' avaliações iniciais · até ' +
          maximum +
          ' de ' +
          exhaustive +
          ' no total. Com até cinco repetições, o limite é de ' +
          maxProbes +
          ' medições. Custo de uma análise.'
        f.estimateId = estimateId
        submit.disabled = false
      } catch (error) {
        if (current()) output.textContent = error.message
      }
    }, 180)
  }
  f.addEventListener('input', update)
  update()
}
function coverageDetails(c) {
  if (!c || (c.mode === 'exhaustive' && !c.requiresRerun)) return ''
  const title = c.requiresRerun ? 'Cobertura parcial' : 'Cobertura integral'
  const seed = c.mode === 'exhaustive' || c.seed === undefined ? '' : ' · semente ' + h(c.seed)
  const text =
    title +
    ' · ' +
    c.measured.length +
    '/' +
    c.universe.length +
    ' estados medidos · ' +
    c.gaps.length +
    (c.gaps.length === 1 ? ' lacuna' : ' lacunas') +
    (c.exhausted ? ' · orçamento esgotado' : '')
  return (
    '<section class="stack">' +
    note(text, c.requiresRerun ? 'warn' : '') +
    '<small>' +
    h(coverageModes[c.mode]) +
    seed +
    ' · ' +
    c.expanded.length +
    ' estados adicionais</small>' +
    (c.requiresRerun
      ? '<p>Para comprovar a correção, repita a matriz exaustiva e confira os estados sem resultado confiável.</p><details><summary>Ver lacunas</summary><p>' +
        c.gaps.map(code).join(' · ') +
        '</p></details>'
      : '') +
    '</section>'
  )
}

function selectionFields() {
  const { budget = 5, pinned = [], excluded = [], reason = '' } = p.selection || {}
  return (
    select(
      'budget',
      'Orçamento do grupo por regra',
      [1, 2, 3, 4, 5].map((n) => [n, n + (n === 1 ? ' PR' : ' PRs') + ' · até ' + 2 ** n + ' estados']),
      budget,
    ) +
    '<p>O PR alvo sempre entra. Para os demais, informe números separados por vírgulas. As listas valem para todo o projeto quando a combinação está ativa.</p>' +
    '<div class="cols">' +
    field('pinned', 'Fixar PRs', pinned.join(', '), 'text', 'placeholder="Ex. 12, 27"') +
    field('excluded', 'Excluir PRs', excluded.join(', '), 'text', 'placeholder="Ex. 34"') +
    '</div>' +
    field('reason', 'Justificativa das listas · visível no projeto', reason, 'text', 'maxlength="160"') +
    note(
      'Ao fixar ou excluir, informe o motivo. Alterações geram nova análise dos PRs acompanhados e podem consumir cota.',
    )
  )
}
const incidentNames = {
  opentelemetry: 'OpenTelemetry',
  sentry: 'Sentry',
  grafana: 'Grafana',
  datadog: 'Datadog',
}
const incidentSignals = {
  error: 'Erro',
  warning: 'Aviso',
  no_data: 'Sem dados',
  recovered: 'Recuperação',
  reminder: 'Lembrete',
}
function incidentEndpoint(channel) {
  const hints = {
    opentelemetry: 'OTLP/HTTP em JSON sem compressão. Use Bearer e acrescente /v1/traces ou /v1/logs.',
    sentry: 'Assine o evento error.created com o segredo da integração do Sentry.',
    grafana: 'HMAC-SHA256 com X-Grafana-Alerting-Signature e X-Counter-Timestamp em segundos.',
    datadog: 'Envie o modelo JSON de monitor com Authorization Bearer. Veja o guia de incidentes.',
  }
  return '<code>' + h(location.origin + channel.path) + '</code><p>' + hints[channel.source] + '</p>'
}
function incidentControl(source, channels) {
  const channel = channels.find((c) => c.source === source)
  const label = incidentNames[source]
  if (!channel) return row(label, 'Inativo', btn('incidentSetup', 'Conectar', 'alt tiny', 'create:' + source))
  const target = [source, channel.revision, channel.sentryProject].join(':')
  return row(
    label,
    incidentEndpoint(channel),
    btn('incidentSetup', 'Trocar chave', 'alt tiny', 'rotate:' + target) +
      btn('incidentSetup', 'Revogar', 'danger tiny', 'revoke:' + target),
  )
}
function incidentSetup(id) {
  const [action, source, revision, external] = id.split(':')
  const label = { create: 'Conectar', rotate: 'Trocar chave', revoke: 'Revogar' }[action]
  let fields = hidden('source', source) + hidden('action', action)
  if (revision) fields += hidden('revision', revision)
  if (action === 'revoke')
    fields += note(
      'Novas entregas serão recusadas. Os incidentes anteriores expiram no prazo original.',
      'warn',
    )
  else {
    if (revision) fields += note('A credencial anterior deixará de funcionar imediatamente.', 'warn')
    if (source === 'sentry')
      fields +=
        field(
          'sentryProject',
          'ID do projeto no Sentry',
          external,
          'text',
          external ? 'readonly' : 'required inputmode="numeric"',
        ) +
        field(
          'secret',
          'Segredo da integração',
          '',
          'password',
          'required minlength="24" maxlength="256" autocomplete="new-password"',
        )
    else fields += note('A chave será exibida uma única vez. Guarde-a nos segredos da origem.')
  }
  modal(
    label + ' · ' + incidentNames[source],
    form('incident-source', fields, label) + link('incidents', 'Voltar'),
  )
}
function replaySetup(incident, temporal = false) {
  const example = temporal
    ? {
        format: 'counter/deliveries/1',
        kind: 'synthetic',
        seed: 55,
        policy: { write: 'check', webhook: 'arrival' },
        deliveries: [
          { service: 'ledger', target: 'r1', version: 1, sentMs: 0, copies: 2, barrier: 'b1' },
          { service: 'webhook', target: 'r2', version: 1, sentMs: 0, delayMs: 1200 },
          { service: 'webhook', target: 'r2', version: 2, sentMs: 30, fault: 'after', retryMs: 60 },
        ],
      }
    : {
        format: 'counter/replay/1',
        kind: 'synthetic',
        tables: [{ table: 't1', columns: ['c1'], rows: [[1], [2]] }],
        migrations: [
          {
            up: [{ op: 'add', table: 't1', column: 'c2', value: 0 }],
            down: [{ op: 'drop', table: 't1', column: 'c2' }],
          },
        ],
        probe: { table: 't1', column: 'c2', expected: [0, 0] },
      }
  const fields =
    hidden('incident', incident) +
    hidden('action', 'authorize') +
    note(
      'Revise a versão antes de autorizar. Use synthetic para uma semente ou redacted para um instantâneo já anonimizado. Nunca cole credenciais, dados pessoais ou SQL.',
      'warn',
    ) +
    '<label>Plano de reprodução em JSON<textarea name="plan" class="mono" rows="14" spellcheck="false" autocomplete="off" required>' +
    h(JSON.stringify(example, null, 2)) +
    '</textarea></label>' +
    (temporal
      ? '<small>Os serviços são simulados. A barreira sincroniza as leituras. Para testar a correção, compare com write igual a atomic e webhook igual a version. Mantenha a mesma semente.</small>'
      : '<small>Use aliases t1 a t4 e c1 a c16.</small>') +
    '<small>O plano expira em até 24 horas ou junto com o incidente. Guarde o exemplo seguro para preparar outra versão.</small>' +
    '<label class="tick"><input name="confirmed" type="checkbox" required>Revisei os dados e autorizo esta versão para o executor isolado do projeto.</label>'
  modal(
    (temporal ? 'Simular entregas · ' : 'Reproduzir incidente ') + incident.slice(0, 10),
    form('replay-source', fields, 'Autorizar versão') + link('incidents', 'Voltar'),
    true,
  )
}
function replayConfirm(id, discard) {
  const [sourceId, revision] = id.split(':')
  const fields = hidden('sourceId', sourceId) + hidden('revision', revision)
  const label = discard ? 'Descartar versão' : 'Agendar reprodução'
  const prompt = discard
    ? 'A fonte será excluída. Trabalhos pendentes serão cancelados e resultados em trânsito serão recusados.'
    : 'O executor usará dois bancos descartáveis. O pedido consome uma análise. Confira o resultado em Executor.'
  modal(
    label + ' · ' + revision.slice(0, 12),
    form(
      discard ? 'replay-source' : 'replay',
      fields +
        (discard ? hidden('action', 'discard') : hidden('requestId', crypto.randomUUID())) +
        note(prompt),
      label,
    ) + link('incidents', 'Voltar'),
  )
}
function replayVersions(sources) {
  if (!sources.length) return ''
  return (
    '<h3>Versões autorizadas</h3>' +
    sources
      .map((s) => {
        const id = s.id + ':' + s.revision
        return row(
          (s.format === 'counter/deliveries/1' ? 'Entregas · ' : '') +
            (s.kind === 'redacted' ? 'Instantâneo' : 'Semente') +
            ' · ' +
            h(s.revision.slice(0, 12)),
          'Incidente ' + h(s.incident.slice(0, 10)) + ' · Expira em ' + date(s.expiresAt),
          (p.runner ? btn('replayStart', 'Reproduzir', 'tiny', id) : '<small>Conecte o executor</small>') +
            btn('replayDiscard', 'Descartar', 'danger tiny', id),
        )
      })
      .join('')
  )
}
function incidentRow(item, bindings) {
  const hypotheses = item.hypotheses.map(({ ruleId, ruleRevision }) => {
    const active = bindings.some((r) => r.ruleId === ruleId && r.ruleRevision === ruleRevision)
    const rule = active && data.rules.find((r) => r.id === ruleId && r.ruleRevision === ruleRevision)
    return h(rule ? rule.name : 'Revisão histórica ' + ruleRevision.slice(0, 12))
  })
  const detail = [date(item.observedAt), item.environment, item.httpStatus && 'HTTP ' + item.httpStatus]
    .filter(Boolean)
    .join(' · ')
  return row(
    incidentNames[item.source] + ' · ' + incidentSignals[item.signal] + ' · ' + h(item.id.slice(0, 10)),
    h(detail) + '<br>' + (hypotheses.length ? 'Hipótese · ' + hypotheses.join(', ') : 'Sem regra associada'),
    (item.deploy
      ? link('incidentImpact', 'Deploy ' + item.deploy.slice(0, 12), item.deploy)
      : '<small>Sem deploy indexado</small>') +
      (owner
        ? link('replaySetup', 'Preparar reprodução', item.id) +
          link('deliverySetup', 'Simular entregas', item.id)
        : ''),
  )
}
async function incidentDialog(cursor = '') {
  const project = pid,
    workspace = ws
  modal(
    'Incidentes',
    '<section id="incident-list" class="stack" aria-live="polite">Consultando o projeto…</section>',
    true,
  )
  const box = el('incident-list')
  const page = await api('incidents?' + new URLSearchParams({ p: project, cursor }))
  if (!box.isConnected || !dlg.open || project !== pid || workspace !== ws) return
  const controls = owner
    ? '<details><summary>Configurar origens</summary>' +
      incidentSources.map((s) => incidentControl(s, page.sources)).join('') +
      '</details>'
    : ''
  const preview = form(
    'incidentPreview',
    select(
      'source',
      'Origem',
      incidentSources.map((s) => [s, incidentNames[s]]),
    ) +
      '<label>Exemplo sintético em JSON<textarea name="payload" rows="4" spellcheck="false" autocomplete="off" required></textarea></label>',
    'Ver prévia local',
  )
  box.innerHTML =
    controls +
    replayVersions(page.replaySources) +
    '<h3>Incidentes do projeto · ' +
    page.total +
    '</h3>' +
    note('Retenção de sete dias. As hipóteses apontam para regras de eventos e precisam de confirmação.') +
    (page.items.map((item) => incidentRow(item, page.bindings)).join('') ||
      '<p>Ainda não há incidentes.</p>') +
    '<div class="flex">' +
    (cursor ? link('incidents', 'Mais recentes') : '') +
    (page.next ? btn('incidents', 'Próximos', 'alt', page.next) : '') +
    '</div>' +
    '<h3>Conferir os campos que serão salvos</h3><p>O exemplo fica no navegador. A prévia não verifica a credencial nem consome a cota.</p>' +
    preview +
    '<pre id="incident-preview" role="status" hidden></pre>'
  const f = box.querySelector('form')
  f.preview = ({ source, payload }) => {
    const output = el('incident-preview')
    output.hidden = false
    f.elements.payload.value = ''
    if (new Blob([payload]).size > incidentBytes) {
      output.textContent = 'O exemplo excede 128 KiB.'
      return
    }
    try {
      const records = previewIncidents(source, JSON.parse(payload), page)
      output.textContent = records.length ? JSON.stringify(records, null, 2) : 'Nenhum sinal de erro no lote.'
    } catch {
      output.textContent = 'Confira a origem, o horário, o formato JSON e o limite de 25 registros.'
    }
  }
}
function verifierPanel() {
  if (!owner || !data.repair) return ''
  const profile = data.repair.verifier
  const q = data.repair.proposal
  let body = profile
    ? '<details><summary>Ambiente protegido</summary><p>Imagem Docker</p><pre>' +
      h(profile.image) +
      '</pre><p>Adaptador</p><pre>' +
      h(profile.adapter) +
      '</pre></details>'
    : note(
        'Use um segundo executor com chave exclusiva, imagem Docker fixa e testes protegidos fora do clone.',
      )
  if (q?.status === 'draft') {
    const v = q.verification
    const labels = {
      waiting: 'Aguardando o verificador independente',
      running: 'Medindo o caso mínimo e a matriz completa',
      publishing: 'Conferindo o HEAD e publicando o Check',
      passed: 'Correção verificada neste commit',
      rejected: 'Correção reprovada · revisão humana obrigatória',
      review: 'Revisão humana obrigatória',
    }
    body +=
      '<p>Commit do rascunho</p><pre>' +
      h(q.commit || 'Revisão indisponível') +
      '</pre>' +
      note(labels[v.status], v.humanReview ? 'warn' : 'good')
    if (v.revision) body += '<p>Identificador da verificação</p><pre>' + h(v.revision) + '</pre>'
    if (v.measured) body += '<p>' + h(v.measured) + ' estados medidos.</p>'
    if (v.reason === 'control') body += note('O caso original não repetiu a falha.')
    if (v.reason === 'incomplete') body += note('Medições ausentes ou incompatíveis com o plano.')
    if (v.reason === 'stale')
      body += note('A revisão perdeu a validade ou o GitHub não confirmou o resultado.')
    if (v.reason === 'source')
      body += note('Confira a prova de origem, a geração do Check e o adaptador do executor original.')
    if (v.checkId)
      body +=
        '<a class="link" rel="noopener" target="_blank" href="https://github.com/' +
        h(p.github.repo) +
        '/pull/' +
        h(q.number) +
        '/checks">Conferir os Checks do rascunho ↗</a>'
    if (profile && q.commit && v.canStart)
      body +=
        note(
          'Uma análise da cota será usada para repetir a falha, verificar a correção e testar as regras vizinhas. O PR continuará em rascunho.',
        ) + btn('verifyRepair', 'Verificar correção · 1 análise', '', q.id)
    body += btn('refresh', 'Atualizar resultado', 'alt')
  }
  if (data.repair.history?.length)
    body +=
      '<details><summary>Últimas verificações</summary>' +
      data.repair.history
        .map(
          (entry) =>
            '<details><summary>' +
            h(date(entry.published)) +
            ' · ' +
            h(entry.commit.slice(0, 12)) +
            ' · ' +
            h(
              entry.invalidated
                ? 'Validade encerrada'
                : { passed: 'Verificada', rejected: 'Reprovada', review: 'Revisão humana' }[entry.status],
            ) +
            '</summary><pre>' +
            h(JSON.stringify(entry, null, 2)) +
            '</pre></details>',
        )
        .join('') +
      '</details>'
  return card(
    'Verificação independente',
    '<div class="stack">' + body + '</div>',
    profile
      ? btn('revokeVerifier', 'Revogar verificador', 'danger')
      : btn('verifierKey', 'Configurar verificador', 'alt'),
  )
}

function repairPanel() {
  const policy = data.repair
  if (!owner || !policy) return ''
  const title = 'Propostas de correção'
  if (!policy.enabled)
    return card(
      title,
      note(
        'Desativadas. Cada proposta exige um caso reproduzido e sua aprovação para abrir um rascunho. Não há merge automático.',
      ),
      btn('repairEnable', 'Configurar propostas', 'alt'),
    )
  const q = policy.proposal
  const summary = row(
    h(policy.agent) + ' · ' + h(policy.paths.join(', ')),
    'Até ' +
      date(policy.expiresAt) +
      ' · ' +
      policy.attempts +
      '/' +
      policy.maxAttempts +
      ' tentativas · ' +
      money(policy.spentCents) +
      ' de ' +
      money(policy.maxCostCents) +
      ' declarados',
    btn('refresh', 'Atualizar', 'alt'),
  )
  let review = note('Aguardando proposta do agente autorizado.')
  if (q) {
    const labels = {
      pending: 'Aguardando sua revisão',
      rejected: 'Proposta recusada',
      publishing: 'Publicando rascunho…',
      draft: 'Rascunho aberto',
      failed: 'Falha na publicação. Confira o vínculo, os SHAs e as permissões do GitHub.',
    }
    review = row(
      h(labels[q.status]) + ' · ' + h(q.path),
      'PR #' + h(q.pr) + ' · ' + h(q.head) + ' · ' + money(q.costCents),
      q.number
        ? '<a class="link" rel="noopener" target="_blank" href="https://github.com/' +
            h(p.github.repo) +
            '/pull/' +
            h(q.number) +
            '">Abrir rascunho #' +
            h(q.number) +
            ' ↗</a>'
        : '',
    )
    if (q.status === 'pending') {
      review += q.before
        ? '<h3>Trecho original</h3><pre>' +
          h(q.before) +
          '</pre><h3>Substituição proposta</h3><pre>' +
          h(q.after) +
          '</pre><small>Identificador da alteração</small><pre>' +
          h(q.digest) +
          '</pre>' +
          note(
            'Confira o trecho no commit indicado. Aprove apenas se a regra e o verificador permanecerem intactos. O rascunho terá como destino a branch do PR participante. A reserva vence em ' +
              date(q.until) +
              '.',
            'warn',
          )
        : note('Trecho indisponível ou reserva vencida. Recuse a proposta para liberar a fila.', 'warn')
      review +=
        '<div class="flex">' +
        (q.before ? btn('repairApprove', 'Aprovar e abrir rascunho', '', q.id) : '') +
        btn('repairReject', 'Recusar', 'alt', q.id) +
        '</div>'
    }
  }
  return card(
    title,
    '<div class="stack">' +
      summary +
      review +
      note(
        'Ao interromper ou vencer o prazo, o Counter recolhe a branch e o rascunho se continuarem intactos.',
      ) +
      '</div>',
    btn('repairStop', 'Interromper propostas', 'danger'),
  )
}

function configureRepairs() {
  const agents = data.mcpTokens
    .filter((token) => token.access === 'handoff' && Date.parse(token.expiresAt) > Date.now())
    .map((token) => [token.agent, token.agent])
  if (!agents.length)
    return modal('Propostas de correção', note('Em Agentes e MCP, emita um token de recebimento de caso.'))
  return modal(
    'Autorizar propostas em ' + p.github.repo,
    form(
      'repairEnable',
      select('agent', 'Agente destinatário', agents) +
        area('paths', 'Arquivos de aplicação em src/ ou app/ · um por linha, até oito', '', 3) +
        field('maxAttempts', 'Tentativas, incluindo recusas', 1, 'number', 'required min="1" max="5"') +
        field(
          'maxCostCents',
          'Custo total declarado pelo agente em centavos de real',
          0,
          'number',
          'required min="0" max="100000"',
        ) +
        field('minutes', 'Prazo em minutos', 15, 'number', 'required min="1" max="60"') +
        note(
          'O GitHub App precisará de escrita em Contents e Pull requests. O push pode acionar CI no repositório. Limite os workflows e mantenha o verificador fora dos arquivos permitidos.',
          'warn',
        ) +
        '<label class="tick"><input type="checkbox" name="consent" required>Autorizo apenas rascunhos em branches temporárias, após minha revisão de cada alteração.</label>',
      'Ativar propostas',
    ),
  )
}
function settings() {
  const c = data.config
  const gh = `<div class="stack">${tag(p.github?.repo || 'Sem vínculo', p.github ? 'good' : '')}${
    p.github
      ? `<p>PRs internos para <b>${h(p.base)}</b> são verificados por webhook.</p>${owner ? '<div class="flex">' + btn('githubCheck', 'Conferir permissões e base', 'alt') + btn('disconnect', 'Desconectar GitHub', 'danger') + '</div><p role="status" id="github-diagnostic"></p>' : ''}`
      : !c.github
        ? note(
            'Configure o GitHub App no servidor. O guia de implantação contém as permissões e eventos.',
            'warn',
          )
        : owner
          ? `<p>Instale o aplicativo e grave o código abaixo em <code>.counter/connect.txt</code> na branch padrão. O arquivo confirma o controle do repositório.</p>${c.app ? `<a class="link" href="https://github.com/apps/${encodeURIComponent(c.app)}/installations/new" target="_blank" rel="noopener">Instalar GitHub App ↗</a>` : ''}<pre>${h(data.proof)}</pre>${form('connect', field('repo', 'Proprietário/repositório'), 'Verificar e conectar')}`
          : ''
  }</div>`
  const config = `<div class="stack"><p>As tarifas são em reais por milhão de tokens. Para usar sua chave, informe-a uma vez. Ela permanece cifrada no servidor.</p><div class="flex">${tag(p.hasKey ? 'Chave própria salva' : c[p.provider] ? 'Chave do servidor' : 'Sem chave de IA', p.hasKey || c[p.provider] ? 'good' : 'warn')}${tag(c.byok ? 'BYOK disponível' : 'BYOK desabilitado')}</div>${
    owner
      ? form(
          'settings',
          field('name', 'Nome do projeto', p.name) +
            field('base', 'Branch base', p.base) +
            select(
              'provider',
              'Provedor',
              [
                ['openai', 'OpenAI'],
                ['anthropic', 'Anthropic'],
              ],
              p.provider,
            ) +
            field('model', 'Modelo', p.model) +
            (c.byok
              ? field('apiKey', 'Substituir chave de API', '', 'password', 'autocomplete="off"') +
                (p.hasKey ? tick('removeKey', 'Remover a chave salva', false) : '')
              : '') +
            `<div class="cols">${field('inputRate', 'Entrada · R$', p.inputRate / 100, 'number', 'min="0" step=".01" required')}${field('outputRate', 'Saída · R$', p.outputRate / 100, 'number', 'min="0" step=".01" required')}</div>` +
            area('spec', 'Contrato de entrada do adaptador', p.spec, 4, false) +
            '<fieldset><legend>Políticas de revisão</legend>' +
            tick('parallel', 'Combinar até cinco PRs internos com a mesma base', p.parallel) +
            selectionFields() +
            coverageFields() +
            select(
              'checkScope',
              'Bloqueio do Check no GitHub',
              [
                ['batch', 'Lote obrigatório · todos os estados'],
                ['individual', 'PR individual · demais PRs exploratórios'],
              ],
              p.checkScope || 'batch',
            ) +
            note(
              'A base precisa passar. No modo individual, falhas que só aparecem com outros PRs ficam visíveis e não bloqueiam o alvo. A auditoria do diff permanece independente.',
            ) +
            tick('blockAudit', 'Bloquear por alertas fortes ou arquivos pendentes', p.blockAudit) +
            tick('requireRuns', 'Exigir regras aprovadas e um executor no GitHub', p.requireRuns) +
            tick(
              'autoAI',
              'Enviar trechos do diff dos PRs e regras ao provedor para gerar testes automaticamente',
              p.autoAI,
            ) +
            note(
              'Ativar o envio pode gerar despesas no provedor. A filtragem local não elimina todos os dados sensíveis.',
              'warn',
            ) +
            '</fieldset>',
          'Salvar configurações',
        )
      : note('Apenas o titular altera as configurações.')
  }</div>`
  return [
    'Gerencie GitHub, modelos e políticas do projeto.',
    panels([
      ['github', 'GitHub', card('GitHub App', gh) + repairPanel() + verifierPanel()],
      ['mcp', 'Agentes e MCP', mcpSettings()],
      [
        'incidents',
        'Incidentes',
        card(
          'Incidentes de produção',
          '<p>Receba sinais de OpenTelemetry, Sentry, Grafana e Datadog. Confira a prévia dos campos permitidos antes de conectar uma origem.</p>' +
            btn('incidents', 'Abrir incidentes'),
        ),
      ],
      ['provider', 'IA e políticas', card('Provedor e regras de revisão', config)],
    ]),
    '',
  ]
}
function activity(items) {
  return (
    items
      .map((x) =>
        row(
          h(x.event.replace(/^Mediu (.+)$/, (_, s) => 'Medição · ' + (statuses[s] || s))),
          h(x.actor) + ' · ' + h(x.target),
          '<small>' + date(x.at) + '</small>',
        ),
      )
      .join('') || '<p>Nenhuma atividade recente.</p>'
  )
}
function team() {
  const permissions = {
    owner: 'Administra o espaço e aprova as regras.',
    editor: 'Cria rascunhos e realiza medições.',
    viewer: 'Consulta os projetos, as regras e os resultados.',
  }
  const members = data.members
    .map(
      (m) => `<details class="member">
    <summary><strong>${h(m.name)}</strong>${status(m.role)}</summary>
    <div class="between"><p>${permissions[m.role]}</p><div class="flex">
    ${owner && m.role !== 'owner' ? link('role', m.role === 'editor' ? 'Apenas leitura' : 'Tornar editor', m.uid) + link('remove', 'Remover', m.uid) : ''}
    </div></div></details>`,
    )
    .join('')
  return [
    'Controle quem pode consultar, testar e aprovar.',
    panels([
      ['people', 'Pessoas', card('Pessoas', members, owner ? btn('invite', 'Convidar', '', '', 'new') : '')],
      ['activity', 'Atividade recente', card('Atividade recente', activity(data.activity))],
    ]),
    btn('password', 'Alterar senha', 'alt') + btn('join', 'Usar convite', 'alt'),
  ]
}
function stopConfirmation() {
  if (!confirmation) return
  clearTimeout(confirmation.next)
  clearTimeout(confirmation.deadline)
  confirmation.controller.abort()
  confirmation = null
}
function watchCheckout() {
  // O redirecionamento só identifica o pedido. O plano vem sempre do espaço autenticado.
  if (!checkoutReturn || section() !== 'planos' || data.workspace.checkoutReturn !== checkoutReturn)
    return stopConfirmation()
  if (confirmation) return
  const attempt = { controller: new AbortController() }
  confirmation = attempt
  let delay = 1000
  async function check() {
    let current
    try {
      current = await api('billing', undefined, attempt.controller.signal)
    } catch {
      // Uma falha transitória de rede não encerra a espera nem libera outra compra.
    }
    if (attempt.controller.signal.aborted || section() !== 'planos') return
    if (current?.id === ws && current.checkoutReturn !== checkoutReturn) {
      data.workspace = current
      return draw()
    }
    delay = Math.min(delay * 2, 8000)
    attempt.next = setTimeout(check, delay)
  }
  attempt.next = setTimeout(check, delay)
  attempt.deadline = setTimeout(() => {
    clearTimeout(attempt.next)
    attempt.controller.abort()
    attempt.timedOut = true
    draw()
  }, 120000)
}
function billing() {
  const w = data.workspace,
    c = data.config
  const waiting = !confirmation
    ? ''
    : confirmation.timedOut
      ? '<div class="note warn" role="status">Ainda não recebemos a confirmação. Se já pagou, evite outra compra. ' +
        btn('verifyCheckout', 'Verificar novamente', 'alt tiny') +
        '</div>'
      : '<div class="note" role="status">Confirmando assinatura… Seu plano será atualizado automaticamente.</div>'
  const canBuy = owner && c.stripe && !w.hasSubscription && !w.selfHosted && !confirmation
  const limit = data.plans[w.plan].runs
  const prices = table(
    ['Plano', 'Mensalidade', 'Projetos', 'Análises por mês', 'Pessoas', ''],
    Object.entries(data.plans).map(([k, v]) => [
      '<strong>' + h(v.name) + '</strong>' + (w.plan === k ? ' ' + tag('Atual', 'good') : ''),
      money(v.brl),
      v.projects,
      number(v.runs),
      v.members,
      canBuy && c.prices.includes(k) ? btn('pay', 'Escolher ' + v.name, 'alt', k) : '',
    ]),
  )
  return [
    'Consumo do mês em UTC e limites de uso.',
    waiting +
      card(
        'Plano ' + h(data.plans[w.plan].name),
        `<div class="stack"><progress aria-label="Consumo mensal" max="${limit}" value="${data.usage}"></progress><p>${number(Math.max(0, limit - data.usage))} análises restantes</p></div>`,
      ) +
      note(
        'Você utilizou ' +
          data.usage +
          ' de ' +
          data.plans[w.plan].runs +
          ' análises. ' +
          (w.selfHosted
            ? 'O espaço inicial usa o plano definido pelo operador.'
            : !c.stripe
              ? 'A cobrança ainda não foi configurada.'
              : ['past_due', 'unpaid'].includes(w.subscription)
                ? 'Pagamento pendente. O plano Free vale até a confirmação do pagamento pelo Stripe. Confira a fatura no portal.'
                : c.checkoutPaused
                  ? 'Novas compras estão suspensas. Assinaturas existentes continuam disponíveis no portal.'
                  : canBuy && c.prices.length
                    ? w.checkoutReturn
                      ? 'Escolha o mesmo plano para retomar o Checkout em aberto.'
                      : 'Tem um cupom? Informe o código ao escolher um plano e confira o total na Stripe.'
                    : 'O portal do Stripe gerencia pagamentos e cancelamentos.'),
      ) +
      card('Comparar planos', prices),
    owner && w.billing ? btn('portal', 'Abrir portal de cobrança') : '',
  ]
}
async function openDetail() {
  const route = detail()
  if (!route || route[2] !== pid) return
  const target = el('view')
  const pending = document.createElement('p')
  pending.setAttribute('role', 'status')
  pending.textContent = 'Carregando evidência…'
  target.prepend(pending)
  try {
    const run = await runRequest(route[3])
    if (target.isConnected && !dlg.open && detail()?.[3] === run.id) showRun(run)
  } catch (e) {
    if (target.isConnected) {
      history.replaceState(null, '', '#execucoes')
      failure(e)
    }
  } finally {
    pending.remove()
  }
}
function filterMatrix(selected) {
  for (const tr of dlg.querySelectorAll('.matrix-results tbody tr')) {
    tr.hidden = selected !== '' && tr.dataset.outcome !== selected
  }
}
const eventReasons = {
  order: 'Fora de ordem',
  missing: 'Evento obrigatório ausente',
  duplicate: 'Limite de ocorrências excedido',
  forbidden: 'Evento proibido',
  unexpected: 'Evento desconhecido',
  transition: 'Transição inválida',
  identity: 'Identificador incompatível',
  deadline: 'Prazo excedido',
}
function observations(events, positions) {
  return (
    '<ol class="observed-events">' +
    positions
      .map((position) => {
        const event = events[position - 1]
        const label = event.name === '?' ? 'Evento oculto' : event.name
        const state = event.from ? ' · ' + event.from + ' → ' + event.to : ''
        return `<li value="${position}" data-position="${position}"><code>+${event.at} ms</code> <b>${h(label)}</b> ${h(event.id)}${h(state)}</li>`
      })
      .join('') +
    '</ol>'
  )
}
function sequenceValue(trace) {
  return `<details><summary>${trace.events.length} eventos</summary>${observations(
    trace.events,
    trace.events.map((_, i) => i + 1),
  )}</details>`
}
function eventPolicyDetails(report) {
  return report.contract?.type === 'events'
    ? `<details><summary>Política usada na medição</summary><pre>${h(JSON.stringify(report.expected, null, 2))}</pre></details>`
    : ''
}
function eventReview(report, summary) {
  if (!summary.deviations)
    return '<small>Sem replay de eventos neste perfil. A prova registra valores por combinação.</small>'
  const order = report.expected.order === 'strict' ? 'estrita' : 'parcial'
  const intro = `<small>Ordem ${order} · tempo desde o primeiro evento · identificadores locais à captura</small>`
  const focus = summary.status.endsWith('-base') ? 0 : (summary.minimal[0] ?? summary.failed[0])
  const entries = [...summary.deviations].sort((a, b) => Number(b.mask === focus) - Number(a.mask === focus))
  return (
    intro +
    entries
      .map((d, i) => {
        const events = report.rows.find((row) => row.mask === d.mask).value.events
        const excerpt = d.positions.length
          ? '<small>Sequência mínima · posições na captura</small>' + observations(events, d.positions)
          : '<small>Captura encerrada com ' + events.length + ' eventos. Faltou ' + h(d.event) + '.</small>'
        return `<details class="event-difference" ${i === 0 ? 'open' : ''}>
      <summary>Primeiro desvio · ${code(d.mask)} · ${h(eventReasons[d.reason])}</summary>
      <div class="event-comparison"><div><small>Esperado</small><p>${h(d.expected)}</p></div>
      <div><small>Observado</small><p>${h(d.observed)}</p></div></div>
      ${excerpt}</details>`
      })
      .join('')
  )
}
function reviewContext(r, s) {
  const rule = data.rules.find((item) => item.id === r.ruleId)
  const decisions = r.decisions?.map((d) => row('Decisão · revisão ' + h(d.revision), h(d.text))).join('')
  const findings = r.finding
  const actions = []
  if (owner && p.runner && r.source === 'worker' && rule?.status === 'approved' && r.report.commits)
    actions.push(btn('repeatRun', 'Repetir ensaio', 'alt tiny'))
  if (write && findings?.status === 'open' && !findings.reviewRequired)
    actions.push(
      findings.protectedBy
        ? btn('resolve', 'Validar correção', 'tiny', findings.id)
        : btn('protect', 'Proteger caso', 'tiny', findings.id),
    )
  const rows = new Map(r.report.rows.map((x) => [x.mask, x.value]))
  const masked = new Set()
  for (const failed of s.failed) {
    for (let bit = 1; bit < s.count; bit *= 2) {
      if (!(bit & failed) && matches(rows.get(failed | bit), r.report))
        masked.add(code(bit) + ' oculta a divergência em ' + code(failed))
    }
  }
  const participants = r.report.branches.map((b, i) => String.fromCharCode(65 + i) + ' · ' + h(b)).join(' / ')
  return `<section class="stack review-context">
    <div class="between"><h3>Revisão da entrega</h3><div class="flex">${actions.join('')}</div></div>
    ${row(rule ? h(rule.name) + ' · ' + status(rule.status) : 'Sem regra vinculada', h(rule?.description))}
    ${coverageDetails(r.coverage)}
    ${eventReview(r.report, s)}
    ${eventPolicyDetails(r.report)}
    ${contractDetails(r.report)}
    ${decisions || '<small>Sem decisão vinculada a esta medição.</small>'}
    <small>${participants}</small>
    <p>${s.count - s.unknown.length}/${s.count} combinações medidas · ${s.rollout.failed}/${s.rollout.total} ordens simuladas com divergência · ${s.rollout.unknown} inconclusivas</p>
    ${masked.size ? note([...masked].join(' · ') + '. O efeito foi observado nas combinações medidas.', 'warn') : ''}
  </section>`
}
function rollbackResults(plans) {
  if (!plans.length) return ''
  const path = (order) => [...order].join(' → ')
  const rows = plans.map((plan) => {
    const failure = plan.steps.find((step) => step.reopened)
    const gap = plan.steps.find((step) => step.reason)
    const best = plan.recommendation
    const reasons = {
      irreversible: 'Retirada irreversível',
      conflict: 'Conflito',
      blocked: 'Retirada bloqueada',
      not_merged: 'Sem merge individual',
      revert: 'Erro de reversão',
    }
    const notes = [
      (plan.deliveryStatus ?? plan.delivery.status) !== 'passed' && 'Entrega sem aprovação',
      failure && 'Falha ao retirar ' + failure.letter,
      gap && (reasons[gap.reason] || 'Medição inconclusiva') + ' · ' + gap.letter,
      plan.status !== 'passed' &&
        (best
          ? 'Alternativa · ' + best.order + ' e retirar ' + path(best.rollback)
          : 'Sem plano aprovado para o mesmo objetivo. Teste uma correção direta.'),
    ].filter(Boolean)
    return [
      h(path(plan.order)),
      h(path(plan.rollback)),
      status(plan.status),
      h(notes.join(' · ') || 'Todas as etapas passaram'),
    ]
  })
  return `<div class="stack rollback-results">
    <h3>Planos de reversão</h3>
    <p>O resultado inclui a entrega e cada retirada. As alternativas preservam o conjunto solicitado.</p>
    ${table(['Entrega', 'Retirar', 'Plano', 'Observação'], rows)}
  </div>`
}
function mergeResults(run) {
  if (!run.report.sequences) return ''
  const { executed, plans } = run.inspection
    ? { executed: run.inspection.sequences, plans: run.inspection.plans }
    : orderAnalysis(run.report)
  const rows = executed.map((sequence) => {
    const blocking = sequence.steps.find((step) => step.status !== 'passed')
    const mask = sequence.steps.find((step) => step.maskedBy)
    const notes = [
      blocking && code(blocking.mask) + (blocking.reason === 'conflict' ? ' · conflito' : ''),
      mask && mask.maskedBy + ' mascarou a divergência',
      sequence.steps.some((step) => step.dependency) && 'Diferenças entre ordens',
      sequence.steps.some((step) => step.different) && 'Diferença em relação à matriz',
    ].filter(Boolean)
    return [
      h([...sequence.order].join(' → ')),
      status(sequence.status),
      number(sequence.elapsedMs) + ' ms',
      h(notes.join(' · ') || 'Todas as etapas passaram'),
    ]
  })
  return `<section class="stack merge-results">
    <h3>Sequências executadas no Git</h3>
    <p>Resultados declarados no relatório, por risco e tempo local. Cada etapa testa uma cópia do commit integrado. A aprovação da matriz permanece independente.</p>
    ${table(['Ordem', 'Resultado', 'Tempo', 'Observação'], rows)}
    ${rollbackResults(plans)}
    <a class="link" href="#laboratorio/${pid}/${h(run.id)}">Conferir etapas e commits no laboratório</a>
  </section>`
}
function profileLimit({ contract, expected: p }) {
  return contract.type === 'performance'
    ? 'p' + p.percentile + ' ≤ ' + number(p.budgetMs) + ' ms'
    : 'Até ' + p.maxChanged + ' px alterados'
}
function profileReading(m) {
  if (m.reason) return h(missingReason[m.reason] || 'Inconclusivo')
  return m.compared ? m.value + ' de ' + m.compared + ' px' : number(m.value) + ' ms'
}
function profileDelta(m, base) {
  if (m.reason || base.reason) return '—'
  const d = m.value - base.value
  return (d > 0 ? '+' : '') + number(d) + (m.compared ? ' px' : ' ms')
}
function visualComparison(policy, pixels) {
  const { width, height, reference } = policy
  function raster(title, source) {
    let rects = ''
    for (let i = 0; i < width * height; i++) {
      const change = pixelChange(policy, pixels, i)
      const fill =
        change === 'masked'
          ? '777'
          : source
            ? source.slice(i * 3, i * 3 + 3)
            : change === 'changed'
              ? 'f72'
              : '222'
      rects +=
        '<rect x="' +
        (i % width) +
        '" y="' +
        Math.floor(i / width) +
        '" width="1" height="1" fill="#' +
        h(fill) +
        '"/>'
    }
    return (
      '<figure><figcaption>' +
      title +
      '</figcaption><svg role="img" aria-label="' +
      title +
      '" viewBox="0 0 ' +
      width +
      ' ' +
      height +
      '" shape-rendering="crispEdges">' +
      rects +
      '</svg></figure>'
    )
  }
  return (
    '<div class="pixel-review">' +
    raster('Referência aprovada', reference) +
    raster('Observado', pixels) +
    raster('Diferença') +
    '</div><small>Laranja indica alteração. Cinza indica área ignorada.</small>'
  )
}
function profileReview(report, { summary, mask, row: focus }) {
  const metrics = summary.metrics
  if (!metrics) return ''
  const p = report.expected,
    m = metrics[mask],
    env = p.environment
  const performance = report.contract.type === 'performance'
  const costs = metrics.filter((item) => item.costMs !== undefined)
  const totalCost = costs.length
    ? number(costs.reduce((sum, item) => sum + item.costMs, 0)) + ' ms'
    : 'indisponível'
  const coverage =
    costs.length === metrics.length
      ? ''
      : ' · ' + costs.length + ' de ' + metrics.length + ' combinações com custo'
  const description = performance
    ? [
        env.platform,
        env.machine,
        env.runtime,
        'Aquecimento de ' + p.warmup + ' por série',
        'Dispersão máxima de ' + p.maxSpreadPct + '%',
      ]
    : [
        env.platform,
        env.browser,
        'Escala ' + number(env.scale),
        p.width + ' × ' + p.height + ' px',
        'Fontes ' + env.fonts.slice(0, 12),
        'Tolerância RGB de ' + p.threshold,
      ]
  const detail = (metric) => {
    const b = metric.bounds
    const stats =
      metric.p50 !== undefined
        ? 'p50 ' +
          number(metric.p50) +
          ' ms · p95 ' +
          number(metric.p95) +
          ' ms · p99 ' +
          number(metric.p99) +
          ' ms · dispersão ' +
          number(metric.spreadPct) +
          '%'
        : b
          ? 'Região em (' + b.x + ', ' + b.y + ') · ' + b.width + ' × ' + b.height + ' px'
          : ''
    const cost =
      metric.costMs === undefined ? 'Custo indisponível' : 'Custo de ' + number(metric.costMs) + ' ms'
    return [stats, metric.samples !== undefined ? metric.samples + ' amostras' : '', cost]
      .filter(Boolean)
      .join(' · ')
  }
  return `<section class="stack profile-review">
    <div class="between"><h3>${performance ? 'Desempenho' : 'Diferença visual'} · ${profileLimit(report)}</h3><small>${(report.repeat ?? 1) === 1 ? '1 execução' : report.repeat + ' execuções'} por combinação</small></div>
    <small>${h(description.join(' · '))} · Mínimo de ${p.minSamples} ${performance ? 'amostras por série' : 'capturas'}</small>
    ${row('Base · ' + profileReading(metrics[0]), detail(metrics[0]))}
    ${mask ? row(code(mask) + ' · ' + profileReading(m), detail(m), '<code>' + profileDelta(m, metrics[0]) + ' vs. base</code>') : ''}
    ${m.reason ? note('Inconclusivo · ' + missingReason[m.reason] + '. Repita o ensaio no ambiente da regra.', 'warn') : ''}
    ${!performance && focus.value ? visualComparison(p, focus.value.pixels) : ''}
    <small>Custo da matriz · ${totalCost}${coverage}. O cálculo soma as durações declaradas pelo adaptador${performance ? ', incluindo o aquecimento' : ''}.</small>
  </section>`
}
function inspectionNote(run) {
  const info = run.inspection
  if (!info) return ''
  const state = {
    current: 'Composição atual do Check na consulta',
    stale: 'Revisão desatualizada · consulte o Check mais recente',
    recorded: 'Medição registrada · sem Check ativo',
  }[info.freshness]
  return `<details class="inspection"${info.freshness === 'stale' ? ' open' : ''}>
    <summary>Inspecionar na CLI e no VS Code · ${h(state)}</summary>
    <p>Use o ID desta execução ou o link desta revisão com um token de leitura do projeto.</p>
    <pre>node cli.mjs inspect ${h(run.id)} --json</pre>
    <small>Para conferir offline, baixe o JSON e abra o relatório no editor.</small>
  </details>`
}
function showRun(r) {
  const { report } = r,
    sample = measurement(report)
  const { summary: s, mask, row: focus } = sample
  const events = report.contract?.type === 'events'
  const lines = [...report.rows].sort((a, b) => size(a.mask) - size(b.mask) || a.mask - b.mask)
  const outcome = (x) =>
    s.unknown.includes(x.mask) ? 'incomplete' : s.failed.includes(x.mask) ? 'failed' : 'passed'
  const m = s.metrics?.[mask]
  const options = [
    ...(s.failed.length ? [['failed', `Divergiram (${s.failed.length})`]] : []),
    ...(s.unknown.length ? [['incomplete', `Inconclusivas (${s.unknown.length})`]] : []),
    ['', `Todas (${s.count})`],
  ]
  const reference =
    s.status === 'failed-base'
      ? note(
          'A base já violava a regra. Esta medição não abre uma nova regressão. Confira os estados intermediários.',
          'warn',
        )
      : s.status === 'unknown-base'
        ? note('A base não pôde ser medida. Revise a referência antes de atribuir a falha.', 'warn')
        : s.minimal.length
          ? note('Combinações mínimas · ' + s.minimal.map(code).join(', '), 'bad')
          : s.pending.length || s.skipped?.length === s.unknown.length
            ? ''
            : s.unknown.length
              ? note('Há medições inconclusivas. Confira os erros da execução.', 'warn')
              : note('As medições passaram para esta entrada.')
  const chart = trend(sample, report.expected)
  const o = s.rollout
  activeRun = r
  modal(
    r.title,
    `<div class="between">
   <div class="flex">${runStatus(s)}${s.finalPassed && s.status !== 'passed' ? tag('Versão final passou', 'good') : ''}
   ${tag(originLabel(r))}<code>${h(r.id)}</code><small>${date(r.at)}</small></div>
   <div class="flex">${btn('download', 'Baixar JSON', 'alt', '', 'download')}
   <a class="btn" href="#laboratorio/${pid}/${h(r.id)}">${icon('lab')}Testar no laboratório</a></div></div>
   ${statGrid([
     [combination(sample), code(mask), 'Mudanças ativas'],
     m
       ? ['Limite', profileLimit(report), h(report.expected.environment.platform)]
       : events
         ? [
             'Política',
             report.expected.steps.length + ' etapas',
             report.expected.order === 'strict' ? 'Ordem estrita' : 'Ordem parcial',
           ]
         : ['Esperado', displayValue(report.expected), h(report.unit)],
     [
       'Observado',
       m
         ? profileReading(m)
         : events && focus.value
           ? focus.value.events.length + ' eventos'
           : displayValue(focus.value),
       m
         ? m.reason
           ? 'Inconclusivo'
           : profileDelta(m, s.metrics[0]) + ' vs. base'
         : focus.value === null
           ? 'Sem medição'
           : deltaText(focus.value, report) +
             (typeof report.expected === 'number' ? ' ' + h(report.unit) : ''),
     ],
     ['Passaram', s.passed + ' / ' + s.count, s.unknown.length + ' inconclusivas'],
   ])}${reference}${s.pending.length ? note(pendingText(s.pending), 'warn') : ''}
   ${profileReview(report, sample)}
   ${reviewContext(r, s)}
   ${inspectionNote(r)}
   ${r.check ? '<details open><summary>' + (r.check.group ? 'Check da fila · ' + h(r.check.group.slice(0,12)) : 'Check do PR #' + h(r.pr)) + ' · ' + (r.check.invalidated || r.inspection?.freshness === 'stale' ? 'Desatualizado' : r.check.status === 'passed' ? 'Aprovado' : 'Requer revisão') + '</summary><p class="check-note">' + h(r.check.note) + '</p></details>' : ''}
   <section class="matrix-results stack"><div class="between"><h3>${s.skipped?.length ? 'Estados da matriz' : 'Combinações medidas'}</h3>${segments('Combinações', options, options[0][0])}</div>
   ${table(
     ['Combinação', 'Valor medido', s.metrics ? 'Diferença vs. base' : 'Diferença', 'Resultado'],
     lines.map((x) => [
       `<code>${code(x.mask)}</code>`,
       s.metrics
         ? profileReading(s.metrics[x.mask])
         : x.value === null
           ? h(missingReason[x.error]) + ' · <code>' + h(x.error) + '</code>'
           : events
             ? sequenceValue(x.value)
             : displayValue(x.value) + ' ' + h(report.unit),
       `<code class="${outcome(x) === 'failed' ? 'accent' : ''}">${s.metrics ? profileDelta(s.metrics[x.mask], s.metrics[0]) : deltaText(x.value, report)}</code>`,
       status(outcome(x)),
     ]),
   )}</section>
   <section class="simulation"><div class="stack"><h3>Ordens simuladas</h3><p>As etapas consultam cada conjunto ativo na matriz, que usa uma ordem fixa de merge.</p>
   ${o.firstBad ? note(o.firstBad.sequence + ' · primeira divergência em ' + o.firstBad.group + (events || s.metrics ? '' : ' com ' + valueText(o.firstBad.value)), 'bad') : ''}
   ${o.firstGood ? note('Passou · ' + o.firstGood) : ''}</div>${chart}</section>
   ${mergeResults(r)}
   <details><summary>Mudanças e commits</summary>${report.branches.map((b, i) => row(String.fromCharCode(65 + i) + ' · ' + h(b), h(report.commits?.[i + 1]?.slice(0, 12)), tag(r.agents?.[i] || 'Sem identificação'))).join('')}</details>`,
    true,
  )
  dlg.classList.add('evidence')
  dlg
    .querySelectorAll('.matrix-results tbody tr')
    .forEach((tr, i) => (tr.dataset.outcome = outcome(lines[i])))
  filterMatrix(options[0][0])
}
function parseReference({ expected, measurementType, paths }) {
  const value = JSON.parse(expected)
  if (measurementType === 'legacy') {
    if (!Number.isSafeInteger(value) || Math.abs(value) > 1e12) throw Error('Inteiro inválido.')
    return { expected: value }
  }
  const contract = { version: 2, type: measurementType }
  if (measurementType === 'json' && paths.trim()) contract.paths = JSON.parse(paths)
  validateContract(contract, value)
  return { expected: value, contract }
}
const examplePolicy = {
  clock: 'relative-ms',
  ids: 'alias',
  order: 'partial',
  steps: [
    { name: 'inicio', id: 'pedido', from: 'novo', to: 'aberto' },
    {
      name: 'fim',
      id: 'pedido',
      from: 'aberto',
      to: 'concluido',
      after: [{ event: 'inicio', withinMs: 50 }],
    },
  ],
}
const exampleProfiles = {
  events: examplePolicy,
  performance: {
    environment: { platform: 'linux-x64', runtime: 'node-24.0.0', machine: 'ci-2cpu' },
    warmup: 2,
    minSamples: 20,
    percentile: 95,
    budgetMs: 100,
    maxSpreadPct: 20,
  },
  visual: {
    environment: {
      platform: 'linux-x64',
      browser: 'chromium-140.0.7339.16',
      scale: 1,
      fonts: 'a'.repeat(64),
    },
    width: 3,
    height: 2,
    masks: [{ x: 2, y: 1, width: 1, height: 1 }],
    reference: 'fff000000fff000000',
    threshold: 1,
    maxChanged: 0,
    minSamples: 2,
  },
}
function originDetails(origin) {
  return `<section class="test-origin stack">
    <div class="between"><h3>Origem da sugestão</h3>${tag(runtimeLabels[origin.runtime])}</div>
    <code>${h(origin.test)} · linha ${origin.line}</code>
    <small>Manifesto · ${h(origin.manifest)}</small>
    <p>${h(explainOrigin(origin.kind))}</p>
    <small>Adaptador sugerido · <code>CP_RUNTIME=${h(origin.runtime)}</code>. Confira se o seu adaptador implementa esta entrada e o contrato. A configuração do executor continua a mesma.</small>
  </section>`
}
function discoverTests() {
  const project = pid
  const workspace = ws
  modal(
    'Analisar testes',
    `<p>Escolha a raiz do repositório ou de um módulo. O navegador lê manifestos e testes de Node.js, Python, Go e Rust sem instalar pacotes nem executar código.</p>
    <div class="between">
      <label class="btn folder-pick">${icon('search')} Escolher pasta
      <input type="file" webkitdirectory multiple id="test-folder" aria-describedby="folder-privacy"></label>
      ${btn('close', 'Descartar', 'alt')}
    </div>
    <small id="folder-privacy">A análise fica neste navegador. Ao salvar um rascunho, o Counter recebe os campos revisados e a origem, incluindo os caminhos relativos.</small>
    <div id="scan-status" role="status"></div><div id="scan-results" class="stack"></div>`,
    true,
  )
  const input = el('test-folder'),
    message = el('scan-status'),
    results = el('scan-results')
  let controller
  dlg.addEventListener('close', () => controller?.abort(), { once: true })
  input.addEventListener('change', async () => {
    if (!input.files.length) return
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    const current = () =>
      !signal.aborted && input.isConnected && dlg.open && pid === project && ws === workspace
    message.textContent = 'Procurando testes compatíveis…'
    results.replaceChildren()
    try {
      const { suggestions, notices } = await inspectFolder(input.files, signal)
      if (!current()) return
      message.textContent =
        suggestions.length === 1 ? '1 sugestão para revisar' : suggestions.length + ' sugestões para revisar'
      results.innerHTML =
        (notices.length
          ? `<details class="scan-notices" ${suggestions.length ? '' : 'open'}>
        <summary>Itens para conferir · ${notices.length}</summary><ul>${notices.map((t) => `<li>${h(t)}</li>`).join('')}</ul>
        <small>Confira os manifestos e as asserções ou selecione um módulo menor.</small></details>`
          : '') +
        (suggestions.length > 6
          ? field('searchTests', 'Filtrar sugestões', '', 'search', 'autocomplete="off"')
          : '') +
        suggestions
          .map(({ origin, rule, budget, reason }, index) => {
            const existing =
              discoveryTarget(data.rules, origin.test) ??
              data.rules.find((r) => r.discovery?.test === origin.test && r.status === 'draft') ??
              data.rules.find((r) => r.discovery?.test === origin.test)
            const label =
              existing?.status === 'draft' && existing.supersedes
                ? 'Ver substituição pendente'
                : 'Ver regra · ' + statuses[existing?.status]
            return `<article class="test-candidate">
            <div class="between"><strong>${h(origin.test)}</strong><div class="flex">${tag(runtimeLabels[origin.runtime])}${tag(rule.contract.type)}</div></div>
            <small>${h(origin.manifest)} · teste na linha ${origin.line}</small>
            <p>${h(reason)}</p>
            <div class="between"><code>${h(budget)}</code><div class="flex">
            ${existing ? btn('viewDiscovery', label, 'alt tiny', existing.id) : ''}
            <button type="button" class="btn tiny" data-candidate="${index}">Revisar sugestão</button></div></div>
          </article>`
          })
          .join('')
      const filter = results.querySelector('input[type="search"]')
      filter?.addEventListener('input', () => {
        for (const card of results.querySelectorAll('article'))
          card.hidden = !card.textContent.toLowerCase().includes(filter.value.toLowerCase().trim())
      })
      for (const button of results.querySelectorAll('[data-candidate]'))
        button.addEventListener('click', () => {
          if (!current()) return
          const suggestion = suggestions[button.dataset.candidate]
          controller.abort()
          ruleForm(suggestion.rule, suggestion.origin)
        })
    } catch (error) {
      if (current()) message.textContent = error.message
    } finally {
      if (current()) input.value = ''
    }
  })
}
function ruleForm(r, origin) {
  const targets = origin ? data.rules.filter((item) => item.status === 'approved') : []
  const replacement = targets.length
    ? select('supersedes', 'Depois da aprovação do titular', [
        ['', 'Criar regra independente'],
        ...targets.map((item) => [item.id, 'Substituir ' + item.name + ' · ' + item.id.slice(0, 8)]),
      ], '')
    : ''
  const fields =
    field('name', 'Regra', r?.name, 'text', 'required maxlength="140"') +
    area('description', 'Motivo e comportamento esperado', r?.description, 3, false) +
    area('input', 'Entrada JSON', JSON.stringify(r?.input || { total: 1200 }, null, 2)) +
    select(
      'measurementType',
      'Formato de medição',
      [
        ...(origin ? [] : [['legacy', 'Inteiro · adaptador original']]),
        ['integer', 'Inteiro · v2'],
        ['boolean', 'Booleano · v2'],
        ['json', 'Objeto ou lista JSON · v2'],
        ['events', 'Eventos e transições · v2'],
        ['performance', 'Desempenho · v2'],
        ['visual', 'Diferença visual · v2'],
      ],
      r?.contract?.type ?? 'legacy',
    ) +
    `<small id="performance-fields">Fixe o ambiente e um orçamento em ms. Defina o aquecimento, pelo menos 5 amostras por série, o percentil (50, 95 ou 99) e a dispersão máxima em %.</small>
    <small id="visual-fields">Use uma região sintética de até 256 pixels RGB444 e pelo menos duas capturas. Zere cada pixel mascarado com 000. Substitua o navegador e o SHA-256 das fontes pelos do ambiente de teste. A referência ficará no histórico.</small>
    <div id="event-fields"><small>Use o relógio relativo em ms e identificadores simbólicos. Cada etapa ocorre uma vez por padrão. Use <code>max: 0</code> para proibir um evento. O prazo em <code>withinMs</code> começa na primeira ocorrência do predecessor.</small>
    <details><summary>Exemplo de política</summary><pre>${h(JSON.stringify(examplePolicy, null, 2))}</pre></details></div>` +
    area(
      'expected',
      'Valor esperado ou política em JSON',
      JSON.stringify(r?.expected ?? 1200, null, exampleProfiles[r?.contract?.type] ? 2 : 0),
      2,
    ) +
    `<div id="path-fields">${area('paths', 'Caminhos e tolerâncias em JSON (opcional)', r?.contract?.paths ? JSON.stringify(r.contract.paths) : '', 2, false)}
    <small>Em branco, compara tudo. Para comparar só o total, use <code>[{"path":"/total","tolerance":0.1}]</code>.</small></div>` +
    field('unit', 'Unidade', r?.unit || 'tokens', 'text', 'required maxlength="24"') + replacement
  const preview = `<section class="card stack"><h3>Prévia da regra</h3><div id="preview"></div>
   ${origin ? btn('close', 'Descartar', 'alt') : ''}
   <p>O titular confere o rascunho antes de disponibilizá-lo ao executor.</p></section>`
  modal(
    origin ? 'Revisar sugestão' : r ? 'Nova versão da regra' : 'Nova regra',
    origin
      ? form(
          'rule',
          `<div class="editor suggested-rule">${originDetails(origin)}<div class="stack suggested-fields">${fields}</div>${preview}</div>`,
          'Salvar para revisão',
        )
      : `<div class="editor">${form('rule', fields, 'Salvar para revisão', r?.id || '')}${preview}</div>`,
    true,
  )
  const f = dlg.querySelector('form')
  if (origin) {
    f.discovered = { origin, project: pid, workspace: ws }
    f.elements.namedItem('name').focus({ preventScroll: true })
    dlg.scrollTop = 0
  }
  let example = '1200',
    exampleUnit = 'tokens'
  f.addEventListener('input', (event) => {
    const type = event.target.value
    if (
      !r &&
      event.target.name === 'measurementType' &&
      exampleProfiles[type] &&
      f.elements.expected.value === example
    ) {
      example = JSON.stringify(exampleProfiles[type], null, 2)
      f.elements.expected.value = example
      if (f.elements.unit.value === exampleUnit) {
        exampleUnit = type === 'visual' ? 'px' : 'ms'
        f.elements.unit.value = exampleUnit
      }
    }
    previewRule(f)
  })
  previewRule(f)
}
function previewRule(f) {
  const fields = Object.fromEntries(new FormData(f))
  const { name, description, unit, input } = fields
  el('path-fields').hidden = fields.measurementType !== 'json'
  const events = fields.measurementType === 'events'
  for (const id of ['event', 'performance', 'visual'])
    el(id + '-fields').hidden = id === 'event' ? !events : fields.measurementType !== id
  f.elements.expected.rows = exampleProfiles[fields.measurementType] ? 12 : 2
  let reference,
    invalid = ''
  try {
    reference = parseReference(fields)
  } catch {
    invalid = usesProfile({ type: fields.measurementType })
      ? 'Confira o ambiente, as amostras, os limites e a referência da política.'
      : events
        ? 'Revise os nomes, as transições, os predecessores e os prazos da política.'
        : 'Confira o valor esperado e os caminhos para o formato selecionado.'
  }
  if (invalid && f.discovered?.origin.kind === 'p95' && fields.measurementType === 'performance')
    invalid = 'Preencha platform, runtime e machine com o ambiente do executor e confira o orçamento.'
  f.elements.namedItem('expected').setCustomValidity(invalid)
  let value,
    error = ''
  try {
    const obj = JSON.parse(input)
    if (!obj || Array.isArray(obj) || typeof obj !== 'object') error = 'Use um objeto JSON.'
    else if (new Blob([JSON.stringify(obj)]).size > 5000) error = 'A entrada excede 5.000 bytes.'
    value = JSON.stringify(obj, null, 2)
  } catch {
    error = 'Corrija a entrada JSON para continuar.'
  }
  const preview = el('preview')
  preview.innerHTML = `<h3>${h(name || 'Sem nome')}</h3><p>${h(description)}</p>
    ${error ? '' : `<pre>${h(value)}</pre>`}
    <p>Esperado <strong>${reference ? displayValue(reference.expected) : '—'} ${h(unit)}</strong></p>
    <div role="status">${error || invalid ? tag(error || invalid, 'bad') : tag('Entrada JSON válida', 'good')}</div>`
  f.elements.namedItem('input').setCustomValidity(error)
}
const hidden = (key, value) => '<input type="hidden" name="' + key + '" value="' + h(value) + '">'
const justification = () =>
  field(
    'reason',
    'Justificativa (10 a 500 caracteres)',
    '',
    'text',
    'required minlength="10" maxlength="500"',
  )
const proofDate = (at) =>
  new Date(at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC'
const rejections = {
  review_required: 'O histórico exige revisão.',
  rule_mismatch: 'A versão ou o contrato da regra é incompatível.',
  stale_proof: 'A execução começou antes da última ocorrência.',
  source_insufficient: 'A origem não atende ao caso ou o ensaio perdeu a validade.',
  proof_inconclusive: 'A matriz divergiu, está incompleta ou tem repetições insuficientes.',
  coverage_missing: 'A base, os participantes ou o adaptador não correspondem ao caso.',
  mapping_required: 'O titular precisa conferir a correspondência entre commits.',
  incident_revision: 'Use um único commit de correção, filho direto da revisão defeituosa.',
  incident_source: 'A fonte obrigatória expirou, foi descartada ou perdeu a validade.',
  incident_unconfirmed: 'A medição da revisão defeituosa perdeu a validade. Repita a execução.',
  incident_superseded: 'Há um ensaio mais recente desta correção. Confira o resultado da última execução.',
}
function proofItems(page) {
  const available = page.items.filter((x) => !x.reason && (!x.equivalent || owner)).length
  const list = page.items
    .map((x) => {
      const blocked = x.reason || (x.equivalent && !owner)
      const label = x.reason
        ? rejections[x.reason] || 'Prova indisponível.'
        : x.equivalent
          ? 'Nova versão compatível · exige confirmação do titular'
          : 'Prova elegível'
      const commits = x.commits?.map((sha) => sha.slice(0, 8)).join(' · ')
      const action = blocked
        ? x.reason === 'mapping_required' && owner
          ? link('reviewMapping', 'Revisar commits', x.id)
          : ''
        : btn('selectProof', 'Selecionar', 'tiny', x.id)
      return row(
        h(x.title) + ' · ' + h(originLabel(x)),
        h(proofDate(x.at)) +
          ' · ' +
          h(x.ruleId?.slice(0, 8) || 'Sem regra') +
          (commits ? '<br>' + h(commits) : '') +
          '<br>' +
          h(label) +
          (blocked ? '' : ' · <code>' + h(x.id) + '</code>'),
        action,
      )
    })
    .join('')
  const count =
    '<small role="status">' +
    available +
    ' de ' +
    page.items.length +
    ' disponíveis para seleção nesta página</small>'
  return (list ? count + list : note('Nenhuma execução para estes filtros.')) + pager(page, 'proofs')
}
async function browseProofs(action) {
  const target = el('proofs')
  const current = target.page
  const filters =
    action === 'filterProofs' ? Object.fromEntries(new FormData(dlg.querySelector('form'))) : current.filters
  const trail = turnPage(current, action)
  const query = new URLSearchParams({ ...filters, p: pid, issueId: target.dataset.id, cursor: trail.at(-1) })
  const page = await api('proofs?' + query)
  if (!target.isConnected || current !== target.page || !dlg.open) return
  if (page.lastRun !== current.lastRun) throw Error('Há uma nova ocorrência. Feche e atualize a lista.')
  target.page = { ...page, trail, filters }
  target.innerHTML = proofItems(target.page)
  target.focus()
}
async function proofPicker(id) {
  const direct = activeRun?.finding?.id === id && dlg.open
  const target = direct ? dlg.querySelector('.review-context') : el('findings')
  const issue = direct ? activeRun.finding : data.analysis.find((x) => x.id === id)
  const page = await api('proofs?p=' + pid + '&issueId=' + id + '&cursor=')
  if (!target?.isConnected || Boolean(direct) !== dlg.open) return
  if (page.lastRun !== issue.lastRun || page.ruleId !== (issue.protectedBy || issue.ruleId))
    throw Error('O caso mudou. Atualize a lista.')
  page.trail = ['']
  page.filters = {}
  const options = data.rules.map((r) => [r.id, r.name + ' · ' + r.id.slice(0, 8)])
  modal(
    'Comprovar correção',
    note(
      issue.title +
        ' · Regra ' +
        page.ruleId.slice(0, 8) +
        (issue.requiredSource === 'worker' ? ' · Exige executor.' : ' · Mesma base e participantes.'),
    ) +
      form(
        'filterProofs',
        '<div class="cols">' +
          select('ruleId', 'Versão da regra', [['', 'Todas as versões'], ...options]) +
          select('source', 'Origem', [
            ['', 'Todas'],
            ['worker', 'Executor'],
            ['upload', 'Importado'],
          ]) +
          field(
            'revision',
            'Início do commit',
            '',
            'text',
            'pattern="[a-fA-F0-9]{4,64}" placeholder="Ex. a2b9"',
          ) +
          field('date', 'Dia da execução (UTC)', '', 'date', '') +
          '</div>',
        'Filtrar provas',
        id,
      ) +
      '<div tabindex="-1" id="proofs" aria-label="Provas disponíveis" data-id="' +
      h(id) +
      '">' +
      proofItems(page) +
      '</div>',
    true,
  )
  el('proofs').page = page
  el('proofs').issue = issue
  el('proofs').focus()
}
function proofComparison(before, after, rule) {
  if (!before || !after) return note('Comparação indisponível para esta versão do histórico.', 'warn')
  const byMask = new Map(after.map((x) => [x.mask, x]))
  const metric = (x) => (usesProfile(rule.contract) && x?.value != null ? profileMetric(x.value, rule) : null)
  const value = (x) => {
    if (x?.value == null) return 'Inconclusiva'
    const m = metric(x)
    if (m) return profileReading(m) + ' · custo de ' + number(m.costMs) + ' ms'
    return rule.contract?.type === 'events'
      ? sequenceValue(x.value)
      : displayValue(x.value) + ' ' + h(rule.unit)
  }
  const lines = [...before]
    .sort((a, b) => a.mask - b.mask)
    .map((x) => {
      const y = byMask.get(x.mask)
      return [
        code(x.mask),
        value(x),
        value(y),
        !matches(y?.value, rule)
          ? 'Revisar'
          : x.value === null || metric(x)?.reason
            ? 'Agora medida'
            : matches(x.value, rule)
              ? 'Preservada'
              : 'Corrigida',
      ]
    })
  const passed = after.filter((x) => matches(x.value, rule)).length
  return (
    '<section class="stack comparison"><h3 tabindex="-1">Antes e depois · ' +
    passed +
    '/' +
    after.length +
    ' passaram</h3>' +
    table(['Combinação', 'Antes', 'Depois', 'Resultado'], lines) +
    '</section>'
  )
}
function confirmProof(action, runId) {
  const target = el('proofs')
  const id = target.dataset.id
  const issue = target.issue
  const proof = target.page.items.find((x) => x.id === runId)
  const metadata = hidden('lastRun', issue.lastRun) + hidden('runId', runId)
  if (action === 'reviewMapping') {
    const from = issue.scope.participants.map((x) => x.sha)
    const to = proof.commits.slice(1)
    modal(
      'Revisar correspondência',
      form(
        'map',
        note('Confira a identidade e a ordem das mudanças no Git. Esta revisão não encerra o caso.') +
          table(
            ['Original', 'Correção'],
            from.map((sha, i) => ['<code>' + h(sha) + '</code>', '<code>' + h(to[i]) + '</code>']),
          ) +
          hidden('from', from.join(',')) +
          hidden('to', to.join(',')) +
          metadata +
          justification(),
        'Confirmar correspondência',
        id,
      ),
      true,
    )
  } else {
    const rule = data.rules.find((r) => r.id === proof.ruleId)
    if (!rule) throw Error('Uma nova versão está disponível. Atualize o painel.')
    const before = target.page.ruleId
    modal(
      proof.equivalent ? 'Reconhecer versão equivalente' : 'Confirmar correção',
      form(
        proof.equivalent ? 'equivalent' : 'resolve',
        '<p>' +
          h(proof.title) +
          ' · ' +
          h(originLabel(proof)) +
          ' · ' +
          proofDate(proof.at) +
          '</p>' +
          '<code>' +
          h(runId) +
          '</code>' +
          metadata +
          contractDetails(rule) +
          proofComparison(target.page.before, proof.observations, rule) +
          (proof.equivalent
            ? note(
                'Regra ' +
                  before.slice(0, 8) +
                  ' → ' +
                  rule.id.slice(0, 8) +
                  '. Confirme que a nova versão preserva o comportamento original.',
                'warn',
              ) +
              '<pre>' +
              h(JSON.stringify(rule.input, null, 2)) +
              '</pre><p>Esperado · ' +
              displayValue(rule.expected) +
              ' ' +
              h(rule.unit) +
              '</p>' +
              justification()
            : '') +
          note('O servidor verificará a prova novamente antes de encerrar o caso.'),
        proof.equivalent ? 'Reconhecer e comprovar correção' : 'Vincular evidência',
        id,
      ),
      true,
    )
  }
  dlg.scrollTop = 0
  dlg.querySelector('.comparison h3,[name="reason"],[type="submit"]').focus()
}

function confirmAction(action, id, text) {
  modal('Confirmar alteração', form(action, '<p>' + h(text) + '</p>', 'Confirmar', id))
}
async function change(action, id) {
  if (action === 'verifierKey')
    return modal(
      'Configurar verificador',
      form(
        'verifier-key',
        note(
          'No segundo executor, rode node --env-file=.env.worker worker.mjs --verification-profile. Cole os identificadores produzidos pelo ambiente do projeto.',
        ) +
          field('image', 'ID local da imagem Docker', '', 'text', 'required pattern="sha256:[a-f0-9]{64}"') +
          field(
            'adapter',
            'Identidade do adaptador protegido',
            '',
            'text',
            'required pattern="[a-f0-9]{64}"',
          ),
        'Emitir chave exclusiva',
      ),
    )
  if (action === 'revokeVerifier')
    return confirmAction(action, id, 'Revogar o verificador e invalidar o resultado atual?')
  if (action === 'verifyRepair') {
    const q = data.repair?.proposal
    if (q?.id !== id) throw Error('A proposta mudou. Atualize a página.')
    await api('repair-verify', { project: pid, id, digest: q.digest })
    return refresh()
  }
  if (action === 'repairEnable') return configureRepairs()
  if (action === 'repairStop') {
    await api('repair-policy', { project: pid, action: 'stop' })
    return refresh()
  }
  if (action === 'repairApprove' || action === 'repairReject') {
    const q = data.repair?.proposal
    if (q?.id !== id) throw Error('A proposta mudou. Atualize a página.')
    const project = pid
    try {
      await api('repair-review', {
        project,
        id,
        digest: q.digest,
        action: action === 'repairApprove' ? 'approve' : 'reject',
      })
    } finally {
      if (project === pid) await refresh()
    }
    return
  }
  if (action === 'githubCheck') {
    const target = el('github-diagnostic')
    target.textContent = 'Conferindo o vínculo com o GitHub…'
    try {
      const result = await api('github-check', { project: pid })
      target.textContent =
        'Instalação, permissões e eventos conferidos · ' +
        result.repo +
        ' · ' +
        result.base +
        ' · ' +
        result.sha.slice(0, 12) +
        ' · Fila de merge ' + (result.mergeQueue ? 'habilitada' : 'sem permissão ou assinatura') +
        ' · Comentários ' + (result.comments ? 'habilitados' : 'sem escrita') +
        ' · Repetição ' + (result.repeat ? 'habilitada' : 'sem assinatura de Check run')
    } catch (error) {
      target.textContent = error.message
    }
    return
  }
  if (action === 'toggleCases') return browse('findings', action)
  if (action === 'pageNext' || action === 'pageBack')
    return id === 'proofs' ? browseProofs(action) : browse(id, action)
  if (action === 'menu') return menu(!app.classList.contains('menu-open'))
  if (action === 'search') return search()
  if (action === 'account')
    return modal(
      data.username,
      `<div class="flex">${status(data.role)}${h(data.workspace.name)}</div><div class="flex">${btn('password', 'Alterar senha', 'alt')}${btn('logout', 'Sair', 'alt')}</div>`,
    )
  if (action === 'discover' && write) return discoverTests()
  if (action === 'impact') return impactExplorer()
  if (action === 'incidentImpact') return impactExplorer(id)
  if (action === 'incidents') return incidentDialog(id)
  if (action === 'incidentSetup') return incidentSetup(id)
  if (action === 'incidentDetail') {
    selectedRule = id
    location.hash = 'regras'
    return
  }
  if (action === 'incidentRule' && owner) return incidentProposal(data.jobs.find((j) => j.id === id))
  if (action === 'replaySetup') return replaySetup(id)
  if (action === 'deliverySetup') return replaySetup(id, true)
  if (action === 'replayStart' || action === 'replayDiscard') return replayConfirm(id, action === 'replayDiscard')
  if (action === 'selectRule' || action === 'viewDiscovery') {
    if (action === 'viewDiscovery') dlg.close()
    selectedRule = id
    for (const b of app.querySelectorAll('[data-act="selectRule"]'))
      b.setAttribute('aria-pressed', String(b.dataset.id === id))
    el('rule-detail').innerHTML = ruleDetail(data.rules.find((r) => r.id === id))
    return
  }
  if (action === 'login' || action === 'signup') return access(action === 'signup')
  if (action === 'logout') {
    await api('logout', {})
    dlg.close()
    history.replaceState(null, '', '#inicio')
    stopConfirmation()
    data = null
    p = null
    pid = ''
    ws = ''
    return boot()
  }
  if (action === 'refresh') return refresh()
  if (action === 'verifyCheckout') {
    stopConfirmation()
    return draw()
  }
  if (action === 'close') {
    if (activeRun && detail()?.[1] === 'execucoes') history.replaceState(null, '', '#execucoes')
    activeRun = null
    dlg.close()
    dlg.replaceChildren()
    return
  }
  if (action === 'createToken' || action === 'rotateToken') {
    const current = data.mcpTokens.find((t) => t.id === id)
    const details = current
      ? note(
          'O token de ' + current.agent + ' será invalidado imediatamente. O acesso permanece igual.',
          'warn',
        )
      : field(
          'agent',
          'Identificador do agente',
          '',
          'text',
          'required maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]*"',
        ) +
        select(
          'access',
          'Acesso',
          [
            ['read', 'Leitura'],
            ['coordinate', 'Coordenação'],
            ['handoff', 'Receber caso'],
          ],
          'read',
        ) +
        note(
          'Leitura consulta o contexto. Coordenação gerencia tarefas e transfere casos. Receber caso permite consultar e reproduzir somente o caso atribuído, com uma análise da cota por transferência.',
        )
    return modal(
      current ? 'Trocar token' : 'Conectar agente',
      form(
        action,
        details + field('days', 'Validade em dias', 30, 'number', 'min="1" max="365" required'),
        'Emitir token',
        id,
      ),
    )
  }
  if (action === 'revokeToken') {
    const current = data.mcpTokens.find((t) => t.id === id)
    return confirmAction(action, id, 'Revogar o acesso de ' + current.agent + ' a este projeto?')
  }
  if (action === 'project')
    return modal('Criar projeto', form('project', field('name', 'Nome do projeto'), 'Criar projeto'))
  if (action === 'password')
    return modal(
      'Alterar senha',
      form(
        'password',
        field('password', 'Senha atual', '', 'password') +
          field(
            'next',
            'Nova senha de 12 a 160 caracteres',
            '',
            'password',
            'required minlength="12" autocomplete="new-password"',
          ),
        'Encerrar outras sessões e salvar',
      ),
    )
  if (action === 'invite')
    return modal(
      'Convidar pessoa',
      form(
        'invite',
        select('role', 'Permissão', [
          ['viewer', 'Leitura'],
          ['editor', 'Editor'],
        ]),
        'Gerar convite de uso único',
      ),
    )
  if (action === 'join')
    return modal('Entrar na equipe', form('join', field('code', 'Código do convite'), 'Aceitar convite'))
  if (action === 'rule') return ruleForm(data.rules.find((r) => r.id === id))
  if (action === 'generate')
    return modal(
      'Gerar cenário com IA',
      form(
        'generate',
        area('prompt', 'Descreva a mudança e os limites do comportamento', '', 6) +
          note(
            'A solicitação, o contrato de entrada e até 15 regras aprovadas serão enviados ao provedor configurado. Remova dados privados antes de continuar.',
            'warn',
          ),
        'Gerar para revisão',
      ),
    )
  if (action === 'audit')
    return modal(
      'Auditar testes',
      form(
        'audit',
        field('title', 'Título', 'Alterações locais') +
          area('diff', 'Cole a saída de git diff', '', 9) +
          note(
            'O servidor armazena os alertas e os nomes dos arquivos. O diff manual não é enviado a um modelo.',
          ),
        'Examinar alterações',
      ),
    )
  if (action === 'repeatRun' && activeRun && owner) {
    const r = activeRun
    await change('schedule')
    const f = dlg.querySelector('form')
    f.elements.base.value = r.report.commits[0]
    f.elements.heads.value = r.report.commits
      .slice(1)
      .map((sha, i) => sha + ' ' + (r.agents?.[i] || ''))
      .join('\n')
    f.elements.ruleId.value = r.ruleId
    f.elements.coverageMode.value = 'exhaustive'
    f.elements.coverageMode.dispatchEvent(new Event('input', { bubbles: true }))
    f.elements.heads.focus()
    return
  }
  if (owner && (action === 'incidentMeasure' || action === 'incidentFix')) {
    const issue = action === 'incidentFix' && data.analysis.find((i) => i.id === id)
    const rule = data.rules.find((r) => r.id === (issue ? issue.protectedBy : id))
    if (rule?.status !== 'approved') throw Error('A regra precisa estar aprovada.')
    await change('schedule')
    const f = dlg.querySelector('form')
    const instructions = issue
      ? 'Use um único commit, filho direto de ' + issue.incident.broken.slice(0, 12) + '. Mantenha a base e o adaptador.'
      : 'Informe como base o pai direto do commit com defeito.'
    f.insertAdjacentHTML('afterbegin', note(instructions + ' Configure no mínimo duas repetições no executor.'))
    f.elements.base.value = issue ? issue.scope.base : ''
    f.elements.heads.value = issue ? '' : rule.incident.broken
    f.elements.ruleId.value = rule.id
    f.elements.coverageMode.value = 'exhaustive'
    f.elements.coverageMode.dispatchEvent(new Event('input', { bubbles: true }))
    f.elements[issue ? 'heads' : 'base'].focus()
    return
  }
  if (action === 'schedule') {
    modal(
      'Executar sobre commits',
      form(
        'job',
        field('base', 'SHA completo da base') +
          area('heads', 'Um SHA completo por linha, seguido do nome do agente (opcional)', '', 5) +
          select('ruleId', 'Regra', [
            ['', 'Todas as aprovadas'],
            ...data.rules.filter((r) => r.status === 'approved').map((r) => [r.id, r.name]),
          ]) +
          note('Use de um a cinco commits disponíveis no clone do executor.') +
          coverageFields() +
          '<output class="note" data-estimate aria-live="polite"></output>',
        'Colocar na fila',
      ),
    )
    return estimateJob(dlg.querySelector('form'))
  }
  if (action === 'import')
    return modal(
      'Importar medição',
      form(
        'import',
        field('report', 'Relatório JSON', '', 'file', 'accept=".json,application/json" required') +
          select('ruleId', 'Associar regra', [
            ['', 'Sem vínculo'],
            ...data.rules.filter((r) => r.status === 'approved').map((r) => [r.id, r.name]),
          ]) +
          field('agents', 'Agentes na ordem das branches, separados por vírgula', '', 'text', '') +
          `<div class="cols">${field('totalCents', 'Criação · R$', '0', 'number', 'required step=".01" min="0"')}${field('repairCents', 'Correções · R$', '0', 'number', 'required step=".01" min="0"')}</div>` +
          note(
            'Associe uma regra aprovada para medições v2. Esta importação envia o JSON para o espaço da equipe. Para análise local, use o laboratório.',
          ),
        'Importar e analisar',
      ),
    )
  if (action === 'run') {
    const hash = '#execucoes/' + pid + '/' + id
    if (location.hash === hash) return openDetail()
    location.hash = hash
    return
  }
  if (action === 'download') {
    const a = document.createElement('a')
    const report = activeRun.report
    const exported = report.contract ? report : { ...report, format: FORMAT }
    a.href = URL.createObjectURL(new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' }))
    a.download = 'counter-' + activeRun.id + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1500)
    return
  }
  if (action === 'prev' || action === 'more') {
    const next = Math.max(0, offset + (action === 'more' ? 60 : -60))
    if (next >= data.historyTotal) return flash('Última página.')
    const target = el('history')
    const rows = await api('history?p=' + pid + '&offset=' + next)
    if (!target.isConnected) return
    offset = next
    historyRows = rows
    target.innerHTML = filteredHistory()
    return
  }
  if (action === 'protect')
    return modal(
      'Preservar reprodução',
      form(
        'protect',
        area('input', 'Entrada original em JSON, se não houver regra associada', '{}') +
          note(
            'Uma regra aprovada existente será reutilizada. Casos importados exigem uma entrada que reproduza o cenário.',
          ),
        'Criar ou vincular regra',
        id,
      ),
    )
  if (action === 'resolve') return proofPicker(id)
  if (['selectProof', 'reviewMapping'].includes(action)) return confirmProof(action, id)
  if (action === 'dismiss') {
    const issue = data.analysis.find((i) => i.id === id)
    return modal(
      'Descartar por decisão de produto',
      form(
        'dismiss',
        note(
          issue.title +
            ' · O caso será encerrado sem prova de correção. A justificativa ficará no histórico.',
          'warn',
        ) +
          hidden('lastRun', issue.lastRun) +
          justification(),
        'Confirmar descarte',
        id,
      ),
    )
  }
  if (action === 'pay') {
    const resume = data.workspace.checkoutReturn
    return modal(
      (resume ? 'Retomar assinatura ' : 'Assinar ') + (data.plans[id]?.name || ''),
      form(
        action,
        (resume
          ? '<p>O pedido em aberto mantém as condições originais.</p>'
          : field(
              'promotionCode',
              'Código promocional (opcional)',
              '',
              'text',
              'maxlength="128" autocomplete="off" spellcheck="false" autocapitalize="characters"',
            )) + '<p>Confira o total de hoje e o valor das renovações na Stripe antes de confirmar.</p>',
        'Continuar para a Stripe',
        id,
      ),
    )
  }
  const verbs = {
    mcpkey:
      'Permitir que um cliente MCP leia as regras aprovadas e regressões deste projeto? A chave anterior será invalidada.',
    mcprevoke: 'Revogar a chave clássica de leitura deste projeto?',
    approve: 'Disponibilizar esta regra para as próximas execuções e substituir a versão anterior?',
    archive: 'Retirar a regra dos novos testes?',
    disconnect: 'Remover o vínculo e cancelar trabalhos de PR pendentes?',
    key: 'Gerar uma nova chave? A chave anterior deixará de funcionar imediatamente.',
    revoke: 'Revogar a chave de acesso da máquina?',
    remove: 'Remover esta pessoa do espaço?',
    role: 'Alterar o nível de acesso desta pessoa?',
    cancel: 'Cancelar este trabalho?',
    portal: 'Abrir o portal de cobrança no Stripe?',
  }
  if (Object.hasOwn(verbs, action)) {
    const resource = ['approve', 'archive'].includes(action)
      ? data.rules.find((x) => x.id === id)?.name
      : ['role', 'remove'].includes(action)
        ? data.members.find((x) => x.uid === id)?.name
        : action === 'cancel'
          ? id.slice(0, 8)
          : action === 'disconnect'
            ? p.github?.repo
            : ''
    const text = (resource ? resource + ' · ' : '') + verbs[action]
    const previous =
      action === 'approve'
        ? data.rules.find((x) => x.id === id)?.supersedes
        : action === 'archive'
          ? id
          : null
    if (!previous) return confirmAction(action, id, text)
    const view = el('view')
    const impact = await api('rule-impact?p=' + pid + '&ruleId=' + previous)
    if (!view.isConnected || dlg.open) return
    return modal(
      'Confirmar alteração',
      form(
        action,
        '<p>' +
          h(text) +
          '</p>' +
          hidden('impact', impact.revision) +
          (impact.cases.length
            ? note(
                'Casos afetados · ' +
                  impact.cases.length +
                  '. O histórico será preservado. Para validar com outra versão, o titular deve confirmar a equivalência e apresentar nova prova.',
                'warn',
              ) +
              '<div>' +
              impact.cases
                .map((i) =>
                  row(
                    h(i.title),
                    date(i.last) + ' · ' + h(i.minimal?.join(', ') || 'Revisar evidência'),
                    '<code>' + h(i.id.slice(0, 8)) + '</code>',
                  ),
                )
                .join('') +
              '</div>'
            : note('Nenhum caso aberto vinculado.')),
        'Confirmar',
        id,
      ),
    )
  }
}
async function submit(f) {
  const a = f.dataset.action,
    id = f.dataset.id,
    values = Object.fromEntries(new FormData(f))
  if (['signup', 'login', 'password'].includes(a)) {
    if (a === 'password') values.name = data.username
    const result = await api(a, values)
    ws = result.workspace
    pid = ''
    dlg.close()
    await refresh()
    return
  }
  if (a === 'filterProofs') return browseProofs(a)
  if (a === 'impact') return f.sendIndex()
  if (a === 'incidentPreview') return f.preview(values)
  if (a === 'incident-rule') {
    const project = pid,
      workspace = ws
    const draft = await api(a, { ...values, project })
    if (!f.isConnected || !dlg.open || project !== pid || workspace !== ws) return
    selectedRule = draft.id
    dlg.close()
    history.pushState(null, '', '#regras')
    return refresh()
  }
  if (a === 'replay-source' || a === 'replay') {
    const project = pid,
      workspace = ws
    if (values.action === 'authorize') {
      if (!f.elements.confirmed.checked) throw Error('Confirme a autorização.')
      values.confirmed = true
      try {
        values.plan = JSON.parse(values.plan)
      } catch {
        throw Error('JSON de reprodução inválido.')
      }
    }
    await api(a, { ...values, project })
    if (f.elements.plan) f.elements.plan.value = ''
    if (!f.isConnected || !dlg.open || project !== pid || workspace !== ws) return
    if (a === 'replay' || values.action === 'discard') await refresh()
    if (!f.isConnected || !dlg.open || project !== pid || workspace !== ws) return
    flash(
      a === 'replay'
        ? 'Reprodução agendada. Acompanhe em Executor.'
        : values.action === 'discard'
          ? 'Versão descartada.'
          : 'Versão autorizada.',
    )
    return incidentDialog()
  }
  if (a === 'incident-source') {
    const project = pid,
      workspace = ws
    if (f.elements.secret) f.elements.secret.value = ''
    const result = await api(a, { ...values, project })
    if (!f.isConnected || !dlg.open || project !== pid || workspace !== ws) return
    if (result.revoked) return incidentDialog()
    return modal(
      incidentNames[result.source] + ' · Origem configurada',
      incidentEndpoint(result) +
        (result.key
          ? note('Copie a chave agora. Ela só aparece aqui.') + '<pre>' + h(result.key) + '</pre>'
          : '') +
        btn('incidents', 'Voltar aos incidentes', 'alt'),
    )
  }
  let route = a
  let b = { ...values, project: pid }
  if (a === 'repairEnable') {
    if (values.consent !== 'on') throw Error('Confirme a autorização.')
    route = 'repair-policy'
    b = {
      project: pid,
      action: 'enable',
      repo: p.github.repo,
      agent: values.agent,
      approval: 'owner',
      paths: values.paths
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      maxAttempts: Number(values.maxAttempts),
      maxCostCents: Number(values.maxCostCents),
      ttlSeconds: 60 * Number(values.minutes),
    }
  }
  if (['approve', 'archive'].includes(a)) {
    route = 'decide'
    b.ruleId = id
    b.status = a === 'approve' ? 'approved' : 'archived'
  }
  if (a === 'map') {
    b.from = b.from.split(',')
    b.to = b.to.split(',')
  }
  if (['protect', 'resolve', 'map', 'equivalent', 'dismiss'].includes(a)) {
    route = 'regression'
    b.issueId = id
    b.action = a
  }
  if (['protect', 'rule'].includes(a)) b.input = JSON.parse(b.input)
  if (a === 'rule') {
    Object.assign(b, parseReference(b))
    delete b.measurementType
    delete b.paths
    if (f.discovered) {
      const { origin, project, workspace } = f.discovered
      if (pid !== project || ws !== workspace) throw Error('O projeto mudou. Analise a pasta novamente.')
      b.discovery = origin
    } else b.supersedes = id
  }
  if (a === 'cancel') b.jobId = id
  if (a === 'job') {
    if (!f.estimateId) throw Error('Confira a estimativa antes de agendar.')
    const input = jobInput(values)
    const fingerprint = JSON.stringify(input)
    if (f.request?.fingerprint !== fingerprint)
      f.request = {
        fingerprint,
        id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
          n.toString(16).padStart(2, '0'),
        ).join(''),
      }
    b = { ...input, estimateId: f.estimateId, requestId: f.request.id }
  }
  if (a === 'settings') {
    b.coverage = coverageInput(values)
    for (const key of ['coverageMode', 'coverageLimit', 'coverageSeed']) delete b[key]
    const numbers = (s) => {
      if (!s.trim()) return []
      return s.split(',').map((value) => {
        const match = value.trim().match(/^#?([1-9]\d*)$/)
        if (!match) throw Error('Informe os números de PR separados por vírgulas.')
        return Number(match[1])
      })
    }
    b.selection = {
      budget: Number(b.budget),
      pinned: numbers(b.pinned),
      excluded: numbers(b.excluded),
      reason: b.reason,
    }
    for (const key of ['budget', 'pinned', 'excluded', 'reason']) delete b[key]
    for (const k of ['autoAI', 'blockAudit', 'requireRuns', 'parallel', 'removeKey'])
      b[k] = values[k] === 'on'
    for (const k of ['inputRate', 'outputRate']) b[k] = Math.round(Number(b[k]) * 100)
  }
  if (a === 'import') {
    if (b.report.size > 256 * 1024) throw Error('O limite do relatório é de 256 KB.')
    b.report = JSON.parse(await b.report.text())
    if (b.report?.contract?.type === 'events' || usesProfile(b.report?.contract))
      b.report = validate(b.report)
    b.agents = b.agents.split(',').map((x) => x.trim())
    for (const k of ['totalCents', 'repairCents']) b[k] = Math.round(Number(b[k]) * 100)
  }
  if (a === 'role' || a === 'remove') {
    b.uid = id
    b.role = data.members.find((x) => x.uid === id)?.role === 'editor' ? 'viewer' : 'editor'
  }
  if (['createToken', 'rotateToken', 'revokeToken'].includes(a)) {
    route = 'mcp-token'
    b.action = { createToken: 'create', rotateToken: 'rotate', revokeToken: 'revoke' }[a]
    if (id) {
      b.id = id
      b.agent = data.mcpTokens.find((t) => t.id === id).agent
    }
    if (a !== 'revokeToken') b.days = Number(b.days)
  }
  if (a === 'revokeVerifier') {
    route = 'verifier-key'
    b.revoke = true
  }
  if (a === 'mcprevoke') {
    route = 'mcpkey'
    b.revoke = true
  }
  if (a === 'revoke') {
    route = 'key'
    b.revoke = true
  }
  if (a === 'pay' || a === 'portal') {
    route = 'billing'
    b.plan = id
    b.portal = a === 'portal'
  }
  const result = await api(route, b)
  if (route === 'billing') {
    const url = new URL(result.url)
    if (!['checkout.stripe.com', 'billing.stripe.com'].includes(url.hostname) || url.protocol !== 'https:')
      throw Error('URL de cobrança inválida.')
    location.assign(result.url)
    return
  }
  if (a === 'project') {
    pid = result.id
    location.hash = 'inicio'
  }
  if (a === 'join') {
    ws = result.workspace
    pid = ''
  }
  dlg.close()
  if (route === 'verifier-key' && result.key)
    modal(
      'Chave do verificador',
      note(
        'Copie agora para CP_KEY no segundo executor. Nunca entregue esta chave ao agente autor ou ao executor comum.',
      ) +
        '<pre>' +
        h(result.key) +
        '</pre>',
    )
  if (route === 'mcp-token' && result.key)
    modal(
      'Token de ' + result.agent,
      note('Copie agora para os segredos do cliente. O token só aparece aqui.') +
        '<pre>' +
        h(result.key) +
        '</pre>',
    )
  if (a === 'invite' || a === 'key' || a === 'mcpkey')
    modal(
      a === 'invite'
        ? 'Convite válido por 24 horas'
        : a === 'mcpkey'
          ? 'Chave de leitura do projeto'
          : 'Chave privada do executor',
      note('Copie agora. O valor não será exibido outra vez.') +
        '<pre>' +
        h(result.key || result.code) +
        '</pre>',
    )
  if (a === 'rule') selectedRule = result.id
  if (a === 'import') history.pushState(null, '', '#execucoes/' + pid + '/' + result.id)
  await refresh()
  if (!dlg.open && a !== 'import')
    flash(
      result?.reused
        ? a === 'job'
          ? 'Agendamento já recebido. Nenhuma análise adicional foi cobrada.'
          : 'Esta proposta já existe. A versão salva foi preservada.'
        : 'Alteração salva.',
    )
}
function failure(e, f) {
  const reason = e.message?.match(/^Prova recusada \(([a-z_]+)\)/)?.[1]
  const msg = e instanceof SyntaxError ? 'JSON inválido. Revise os dados.' : rejections[reason] || e.message
  const box = f?.querySelector('.form-error') || (dlg.open ? el('modal-error') : null)
  if (box) box.textContent = msg
  else flash(msg, true)
}
function switchView(button) {
  const { group, value } = button.dataset
  for (const b of button.parentElement.children) b.setAttribute('aria-pressed', String(b === button))
  if (group === 'Seção') {
    selectedPanels.set(section(), value)
    for (const panel of button.closest('.panels').querySelectorAll('[data-panel]'))
      panel.hidden = panel.dataset.panel !== value
  } else if (group === 'Combinações') {
    filterMatrix(value)
  } else if (group === 'Nível') {
    for (const group of app.querySelectorAll('.findings')) {
      for (const row of group.querySelectorAll('[data-finding]'))
        row.hidden = !!value && row.dataset.finding !== value
      group.querySelector('p').hidden = !!group.querySelector('[data-finding]:not([hidden])')
    }
  } else {
    if (group === 'Resultado') resultFilter = value
    if (group === 'Origem') sourceFilter = value
    el('history').innerHTML = filteredHistory()
  }
}
document.addEventListener('keydown', (e) => {
  if (dlg.open || el('guidance')?.open || !data) return
  if (e.key === 'Escape' && app.classList.contains('menu-open')) menu(false)
  if (
    e.key === '/' &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.target.closest('input,textarea,select,[contenteditable]')
  ) {
    e.preventDefault()
    search()
  }
})
document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-group]')
  if (button) return switchView(button)
  const a = e.target.closest('a[href^="#"]')
  if (!a) return
  if (a.closest('#matches')) {
    if (a.dataset.rule) selectedRule = a.dataset.rule
    dlg.close()
    if (a.hash === location.hash) draw()
  }
  if (app.classList.contains('menu-open')) menu(false)
})
dlg.addEventListener('close', () => {
  if (!dlg.open) {
    if (activeRun && detail()?.[1] === 'execucoes') history.replaceState(null, '', '#execucoes')
    activeRun = null
    dlg.replaceChildren()
    if (document.activeElement === document.body) el('view')?.focus({ preventScroll: true })
  }
})
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-act]')
  if (!b) return
  b.disabled = true
  try {
    await change(b.dataset.act, b.dataset.id)
  } catch (e) {
    failure(e)
  } finally {
    b.disabled = false
  }
})
document.addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const f = ev.target,
    btn = f.querySelector('[type=submit]'),
    text = btn.textContent
  if (btn.disabled) return
  btn.disabled = true
  btn.textContent = 'Processando…'
  try {
    await submit(f)
  } catch (e) {
    failure(e, f)
    if (f.dataset.action === 'job' && f.isConnected) f.dispatchEvent(new Event('input'))
  } finally {
    btn.disabled = f.dataset.action === 'job' && !f.estimateId
    btn.textContent = text
  }
})
document.addEventListener(
  'input',
  (ev) => {
    const mode = ev.target
    if (mode.name !== 'coverageMode') return
    const box = mode.form.querySelector('[data-sampling]')
    box.hidden = mode.value === 'exhaustive'
    for (const input of box.querySelectorAll('input')) input.disabled = box.hidden
  },
  true,
)
document.addEventListener('change', async (ev) => {
  const { id, value } = ev.target
  if (!['project', 'workspace'].includes(id)) return
  const old = [pid, ws]
  if (id === 'project') pid = value
  if (id === 'workspace') {
    stopConfirmation()
    ws = value
    pid = ''
  }
  try {
    await refresh()
  } catch (e) {
    ;[pid, ws] = old
    ev.target.value = id === 'workspace' ? ws : pid
    if (data) watchCheckout()
    failure(e)
  }
})
window.addEventListener('pagehide', stopConfirmation)
window.addEventListener('pageshow', (ev) => {
  if (ev.persisted && data) draw()
})
window.addEventListener('hashchange', () => {
  if (section() !== 'planos') stopConfirmation()
  if (dlg.open && activeRun) {
    activeRun = null
    dlg.close()
  }
  if (data && !dlg.open) {
    draw()
    window.scrollTo(0, 0)
  }
})
boot().catch((e) => {
  app.innerHTML = empty(
    'sync',
    'Não foi possível abrir o painel',
    h(e.message),
    '<a href="/">Tentar de novo</a>',
  )
})
