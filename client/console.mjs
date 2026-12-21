import { analyze, code, size, FORMAT } from '/lib/matrix.mjs'
const el = (id) => document.getElementById(id)
const app = el('app'),
  dlg = el('dialog')
const iconPaths = {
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
const edition = 'Counter · v1.0.1 Comercial'
const brand = `<div class="brand" title="${edition}"><svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#c3f696"/><path d="M7 11l9-5 9 5-9 5zM7 16l9 5 9-5M7 21l9 5 9-5" stroke="#153a31" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>Counter</div>`
const art = `<svg class="hero-art" viewBox="0 0 490 180" fill="none" role="img" aria-label="Três mudanças convergem. Uma etapa diverge e outra mantém a regra."><g stroke-width="2.8" stroke-linecap="round"><path stroke="#619a85" d="M18 92H452M42 92Q66 92 93 48T151 12H194Q224 12 246 52T292 92"/><path stroke="#bbef8f" d="M18 92H54C108 92 92 162 154 162H312C368 162 363 92 412 92H472"/><path stroke="#ff976b" d="M194 12Q224 12 246 52T292 92H339" stroke-dasharray="6 6"/></g><g stroke="#bff28d" stroke-width="3" fill="#153833">${[
  [18, 92],
  [153, 162],
  [312, 162],
  [473, 92],
]
  .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="8"/>`)
  .join(
    '',
  )}</g><circle cx="193" cy="12" r="8" fill="#1a5145" stroke="#93c5ad" stroke-width="3"/><circle cx="337" cy="92" r="17" fill="#ff9a76"/><path d="m331 86 12 12m-12 0 12-12" stroke="#5f2418" stroke-width="3"/><g font-size="13" font-family="monospace" fill="#b6dacb"><text x="6" y="70">base</text><text x="290" y="59" fill="#ffac8d">2.500</text><text x="201" y="148" fill="#c3f696">1.200 tokens</text></g></svg>`
const h = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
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
  viewer: 'Leitura',
  editor: 'Editor',
  owner: 'Titular',
}
const tag = (s, cls = '') => `<span class="tag ${cls}">${h(s)}</span>`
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
  `<div class="table"><table><thead><tr>${heads.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map((c) => '<tr>' + c.map((x) => `<td>${x}</td>`).join('') + '</tr>').join('')}</tbody></table></div>`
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
  auditoria: ['review', 'Auditoria'],
  fila: ['jobs', 'Executor'],
  agentes: ['agent', 'Agentes e custos'],
  integracoes: ['settings', 'Integrações'],
  equipe: ['team', 'Equipe'],
  planos: ['bill', 'Planos'],
}
const section = () => (Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'inicio')
const checkoutReturn = section() === 'planos' && new URLSearchParams(location.search).get('checkout')
if (checkoutReturn) history.replaceState(null, '', '/#planos')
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
  activeRun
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
  app.innerHTML = `<div class="access"><section class="hero">${brand}<article><div class="eyebrow">Qualidade de software · IA</div><h1>O que quebra <br>quando tudo <br><em>se junta?</em></h1><p>Teste mudanças de vários agentes em conjunto e descubra em qual etapa uma regra deixa de valer.</p>${art}</article><div class="between hero-foot"><span>${edition}</span><a class="flex" href="/lab">Explorar demonstração ${icon('arrow', 16)}</a></div></section><section class="access-right"><div class="entry"><div><h2>${first ? 'Primeiro acesso' : create ? 'Crie sua conta' : 'Entre no seu espaço'}</h2><p>${first ? 'A primeira conta administra o espaço inicial.' : create ? 'Use sua identificação pessoal e uma senha com 12 ou mais caracteres.' : 'Acesse seus projetos, regras e relatórios.'}</p></div>${auth}${first ? '' : link(create ? 'login' : 'signup', create ? 'Já tenho uma conta' : session.open ? 'Criar uma conta' : 'Recebi um convite')}</div></section></div>`
}
async function boot() {
  session = await api('session')
  if (!session.name) return access(false)
  ws = session.workspace
  await refresh()
}
async function refresh() {
  const current = await api('state' + (pid ? '?p=' + encodeURIComponent(pid) : ''))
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
function draw() {
  if (!data) return
  watchCheckout()
  const tab = section(),
    plan = data.plans[data.workspace.plan]
  app.innerHTML = `<div class="shell"><aside class="sidebar">${brand}<div><div class="eyebrow">Espaço</div><select aria-label="Espaço" id="workspace">${opts(
    data.spaces.map((x) => [x.workspace, x.label]),
    ws,
  )}</select></div><nav>${Object.entries(pages)
    .map(([id, [ic, t]]) => `<a href="#${id}" class="${tab === id ? 'current' : ''}">${icon(ic)}${t}</a>`)
    .join(
      '',
    )}<a href="/lab" target="_blank" rel="noopener">${icon('lab')}Laboratório ↗</a></nav><div class="balance"><div class="between"><strong>${h(plan.name)}</strong><small>${h(data.month)}</small></div><progress max="${plan.runs}" value="${data.usage}"></progress><small>${data.usage} de ${plan.runs} análises mensais</small></div></aside><section class="body"><header class="top"><div class="flex"><select id="project" aria-label="Projeto">${
    p
      ? opts(
          data.projects.map((x) => [x.id, x.name]),
          pid,
        )
      : '<option>Sem projeto</option>'
  }</select>${owner ? btn('project', 'Novo', 'alt tiny', '', 'new') : ''}</div><div class="flex"><button type="button" class="icon-btn" data-act="refresh" aria-label="Atualizar">${icon('sync')}</button><span class="avatar">${h(data.username.slice(0, 1).toUpperCase())}</span><button class="link hideSm" data-act="password">${h(data.username)}</button><button class="icon-btn" data-act="logout" aria-label="Sair">${icon('exit')}</button></div></header><div class="content" id="view"></div></section></div>`
  if (!p && !['equipe', 'planos'].includes(tab)) {
    el('view').innerHTML =
      `<article class="welcome"><div class="stack"><h2>Comece com uma regra do seu produto</h2><p>Escolha o que precisa continuar funcionando depois de cada entrega. O Counter mede essa regra entre versões e identifica a menor combinação que falha.</p><div class="flex">${actionNew()}<a class="btn" href="/lab">Testar exemplo</a></div></div>${art}</article>`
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
  el('view').innerHTML =
    `<section class="between title"><div><div class="eyebrow">${h(['equipe', 'planos'].includes(tab) ? data.workspace.name : p.name)}</div><h1>${pages[tab][1]}</h1><p>${subtitle}</p></div><div class="flex">${actions || ''}</div></section><div class="stack">${body}</div>`
}
const addRun = () => (write ? btn('import', 'Importar relatório', 'alt', '', 'file') : '')
const addRule = () => (write ? btn('rule', 'Nova regra', '', '', 'new') : '')
const recent = (list) =>
  list.length
    ? table(
        ['Regra', 'Resultado', 'Estados válidos', 'Data', ''],
        list.map((x) => [
          h(x.title) + (x.pr ? ' · #' + x.pr : ''),
          runStatus(x.summary),
          x.summary.passed + ' / ' + x.summary.count,
          date(x.at),
          link('run', 'Detalhes', x.id),
        ]),
      )
    : empty(
        'runs',
        'Aguardando a primeira medição',
        'Importe um relatório da CLI ou conecte o executor.',
        addRun(),
      )
function overview() {
  const { runs, analysis, rules, jobs } = data
  const last = runs[0],
    issues = analysis.filter((x) => x.status === 'open'),
    active = rules.filter((x) => x.status === 'approved')
  const guide = [
    ['Definir e aprovar uma regra', 'regras', active.length],
    ['Vincular o repositório', 'integracoes', p.github],
    ['Conectar um executor', 'fila', p.runner],
    ['Executar o primeiro teste', 'execucoes', runs.length],
  ]
  const chart = last
    ? card(
        'Última medição',
        `<div class="stack"><div class="between"><h3>${h(last.title)}</h3>${runStatus(last.summary)}</div>${plot(last.summary)}<div class="flex">${tag(last.summary.passed + ' passaram', 'good')}${tag(last.summary.count - last.summary.passed - last.summary.unknown + ' divergiram', 'bad')}${tag(last.summary.unknown + ' incertos', 'warn')}</div><p>${last.summary.rollout.failed} das ${last.summary.rollout.total} ordens simuladas passaram por uma divergência.</p>${last.summary.minimal.length ? note('Combinações mínimas · ' + last.summary.minimal.join(', '), 'bad') : ''}</div>`,
        link('run', 'Abrir', last.id),
      )
    : card(
        'Primeiros passos',
        guide
          .map(([t, k, done]) => row(h(t), '', `<a href="#${k}">${done ? '✓ Concluído' : 'Abrir →'}</a>`))
          .join(''),
      )
  return [
    'Qualidade das entregas e regras acompanhadas.',
    statGrid([
      ['Execuções', data.historyTotal, 'Histórico do projeto'],
      ['Regras aprovadas', active.length, 'Em uso no executor'],
      ['Regressões abertas', issues.length, 'Entre as 30 mais recentes'],
      [
        'Trabalhos pendentes',
        jobs.filter((j) => ['waiting', 'running'].includes(j.status)).length,
        'Entre os últimos 50',
      ],
    ]) +
      `<div class="two">${chart}${card(
        'Atividade do espaço',
        data.activity
          .slice(0, 4)
          .map((x) => row(h(x.event), h(x.actor) + ' · ' + date(x.at)))
          .join('') || '<p>Nenhuma atividade.</p>',
      )}</div>` +
      card(
        'Execuções recentes',
        recent(runs.slice(0, 5)),
        '<a class="link" href="#execucoes">Histórico →</a>',
      ),
    addRun() + addRule(),
  ]
}
function plot(s) {
  const width = 520 / s.count
  return `<svg viewBox="0 0 520 55" class="barChart" role="img" aria-label="Distribuição dos resultados por quantidade">${Array.from({ length: s.count }, (_, i) => `<rect x="${i * width}" y="4" width="${width - 3}" height="47" fill="${i < s.passed ? '#5d9e87' : i < s.count - s.unknown ? '#df7455' : '#daa64d'}" rx="3"/>`).join('')}</svg>`
}
function runs() {
  const findings = data.analysis
    .map((i) =>
      row(
        h(i.title),
        date(i.last) + ' · ' + h(i.minimal.join(', ') || 'Base'),
        status(i.status) +
          link('run', 'Evidência', i.lastRun) +
          (i.reviewRequired
            ? '<span>Revisar histórico legado</span>'
            : write && i.status === 'open'
              ? i.protectedBy
                ? link('resolve', 'Validar correção', i.id)
                : link('protect', 'Proteger caso', i.id)
              : ''),
      ),
    )
    .join('')
  return [
    'Acompanhe falhas, crie testes de regressão e comprove a correção.',
    card('Regressões recentes', findings || '<p>Nenhuma regressão registrada.</p>') +
      card(
        'Histórico',
        `<div id="history">${recent(data.runs)}</div>${data.historyTotal > 60 ? '<div class="between">' + link('prev', '← Voltar') + link('more', 'Próxima página →') + '</div>' : ''}`,
      ),
    addRun(),
  ]
}
function rules() {
  const list = data.rules
    .map(
      (r) =>
        `<section class="card stack"><div class="between"><div class="rule-title"><h3>${h(r.name)}</h3><small>${h(r.author)} · ${date(r.created)} ${r.source ? '· ' + h(r.source) : ''}</small></div>${status(r.status)}</div><p>${h(r.description || 'Sem descrição')}</p><div class="between"><span>Esperado <strong>${r.expected} ${h(r.unit)}</strong></span>${r.reviewer ? tag('Revisão · ' + r.reviewer) : ''}</div><details><summary>Entrada e justificativa</summary><pre>${h(JSON.stringify(r.input, null, 2))}</pre>${r.suggestion ? note(r.suggestion) : ''}${r.usage ? `<small>${h(r.usage.model)} · ${r.usage.inputTokens} tokens de entrada · ${r.usage.outputTokens} de saída</small>` : ''}${r.supersedes ? '<small>Revisão de ' + h(r.supersedes) + '</small>' : ''}</details><div class="flex">${owner && r.status === 'draft' ? btn('approve', 'Aprovar', 'tiny', r.id) : ''}${write ? btn('rule', 'Nova versão', 'tiny alt', r.id) : ''}${owner && r.status !== 'archived' ? link('archive', 'Arquivar', r.id) : ''}</div></section>`,
    )
    .join('')
  return [
    'A cada aprovação, o executor recebe uma nova regra de teste.',
    note(
      'As propostas da IA ficam em revisão. Confira a entrada, o valor esperado e a justificativa antes de aprovar.',
    ) +
      (list
        ? '<div class="grid">' + list + '</div>'
        : card(
            'Memória do projeto',
            empty(
              'rules',
              'Que comportamento precisa ser preservado?',
              'Exemplo — uma geração de 1.200 tokens deve descontar exatamente 1.200, mesmo com eventos parciais.',
              addRule(),
            ),
          )),
    (write ? btn('generate', 'Gerar com IA', 'alt', '', 'spark') : '') + addRule(),
  ]
}
function reviews() {
  return [
    'Sinais de testes enfraquecidos, desativados ou removidos.',
    note(
      'Confira as evidências antes de decidir. Um recurso retirado com seus testes ou uma verificação transformada em tabela pode exigir revisão manual.',
    ) +
      (data.reviews.length
        ? data.reviews
            .map((r) =>
              card(
                h(r.title),
                `<div class="stack"><div class="flex">${tag(r.files + ' arquivos')}${tag(r.tests + ' de teste')}${tag(r.high + ' fortes', r.high ? 'bad' : 'good')}${tag((r.review ?? r.total - r.high) + ' para revisar')}${tag(r.omitted + ' sem diff', (r.blockingOmitted ?? r.omitted) ? 'warn' : '')}${r.blockingOmitted ? tag(r.blockingOmitted + ' pendentes', 'bad') : ''}</div>${r.heads ? '<small>Branches na análise · ' + r.heads.map((x) => '#' + x.pr + ' ' + h(x.agent)).join(' · ') + '</small>' : ''}<div>${r.findings.map((f) => row(h(f.message), h(f.file) + (f.line ? ' · linha ' + f.line : ''), tag(f.level === 'high' ? 'Forte' : 'Revisar', f.level === 'high' ? 'bad' : 'warn'))).join('') || '<p>Nenhum sinal detectado no conteúdo examinado.</p>'}</div>${r.total > 40 ? '<p>Mostrando 40 de ' + r.total + ' alertas.</p>' : ''}</div>`,
                `<small>${date(r.at)}</small>`,
              ),
            )
            .join('')
        : card(
            'Auditorias',
            empty(
              'review',
              'Nenhuma alteração analisada',
              'Cole a saída de git diff ou vincule um repositório para avaliar cada PR.',
            ),
          )),
    write ? btn('audit', 'Analisar diff', '', '', 'review') : '',
  ]
}
function jobs() {
  const instructions = `<div class="stack"><div class="flex">${tag(p.runner ? 'Chave emitida' : 'Sem chave', p.runner ? 'good' : 'warn')}${owner ? btn('key', p.runner ? 'Trocar chave' : 'Gerar chave', 'alt tiny') + (p.runner ? btn('revoke', 'Revogar', 'danger tiny') : '') : ''}</div><p>Execute o serviço em uma máquina isolada com um clone de confiança. A chave fica apenas no executor. A pasta do projeto na nuvem não executa código dos PRs.</p><pre>CP_URL=${h(location.origin)}
CP_KEY=&lt;chave privada&gt;
CP_REPO=/srv/meu-projeto
CP_ADAPTER=/srv/adapter.mjs
CP_GITHUB_REPO=${h(p.github?.repo || 'dono/repo')}
CP_AUTHORS=autor-confiavel
CP_FETCH=1</pre><p>Salve as variáveis fora do repositório. Com Docker ativo e a imagem já baixada, use o comando abaixo.</p><pre>node --env-file=.env.worker worker.mjs</pre><small>O adaptador recebe a entrada como JSON pela entrada padrão e imprime um inteiro. Consulte o exemplo do pacote.</small></div>`
  return [
    'O executor busca trabalhos e devolve os valores medidos.',
    card(
      'Fila e resultados',
      data.jobs
        .map((j) =>
          row(
            'Ensaio ' + h(j.id.slice(0, 8)) + ' · ' + j.rules.length + ' regra(s)',
            date(j.at) +
              ' · ' +
              j.heads.map((x) => (x.pr ? '#' + x.pr : h(x.sha.slice(0, 7)))).join(' + ') +
              (j.note ? '<br>' + h(j.note) : ''),
            status(j.status) +
              (owner && ['running', 'waiting'].includes(j.status) ? link('cancel', 'Cancelar', j.id) : ''),
          ),
        )
        .join('') || '<p>Nenhum trabalho na fila.</p>',
    ) + card('Conectar máquina', instructions),
    owner ? btn('schedule', 'Agendar ensaio', '', '', 'new') : '',
  ]
}
function metrics() {
  const stats = data.metrics,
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
                money(x.spend),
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
  const url = '<pre>' + h(location.origin) + '/mcp</pre>'
  const access = (t) => t.access === 'coordinate' ? 'Coordenação' : 'Leitura'
  const tokens = data.mcpTokens?.map(t => row(
    h(t.agent) + ' ' + tag(access(t)),
    (Date.parse(t.expiresAt) <= Date.now() ? 'Expirou em ' : 'Expira em ') + date(t.expiresAt),
    btn('rotateToken', 'Trocar', 'alt tiny', t.id) + btn('revokeToken', 'Revogar', 'danger tiny', t.id),
  )).join('')
  const agents = !owner ? note('O titular gerencia o acesso de agentes.') :
    data.mcpTokens ? (tokens || '<p>Nenhum agente conectado a este projeto.</p>') +
      btn('createToken', 'Emitir token de agente', 'alt') :
      note('Para conectar agentes ao Brain, configure PostgreSQL com pgvector.')
  const legacy = tag(p.mcp ? 'Chave clássica ativa' : 'Sem chave clássica') +
    (owner ? btn('mcpkey', p.mcp ? 'Trocar chave' : 'Gerar chave', 'alt tiny') +
      (p.mcp ? btn('mcprevoke', 'Revogar', 'danger tiny') : '') : '')
  return card('MCP · Agentes', '<div class="stack"><p>Configure o cliente com Streamable HTTP e um token Bearer por agente.</p>' +
    url + agents + '<strong>Leitura clássica</strong><p>Consultar regras aprovadas e até 30 regressões abertas, sem acesso ao Brain.</p><div class="flex">' +
    legacy + '</div></div>')
}

function settings() {
  const c = data.config
  const gh = `<div class="stack">${tag(p.github?.repo || 'Sem vínculo', p.github ? 'good' : '')}${
    p.github
      ? `<p>PRs internos para <b>${h(p.base)}</b> são verificados por webhook.</p>${owner ? btn('disconnect', 'Desconectar GitHub', 'danger') : ''}`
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
            tick('parallel', 'Combinar até cinco PRs internos com a mesma base', p.parallel) +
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
            ),
          'Salvar configurações',
        )
      : note('Apenas o titular altera as configurações.')
  }</div>`
  return [
    'Gerencie GitHub, modelos e políticas do projeto.',
    `<div class="grid"><div class="stack">${card('GitHub App', gh)}${mcpSettings()}</div>${card('Provedor e regras de revisão', config)}</div>`,
    '',
  ]
}
function team() {
  const members = data.members
    .map((m) =>
      row(
        h(m.name),
        '',
        status(m.role) +
          (owner && m.role !== 'owner'
            ? link('role', m.role === 'editor' ? 'Apenas leitura' : 'Tornar editor', m.uid) +
              link('remove', 'Remover', m.uid)
            : ''),
      ),
    )
    .join('')
  return [
    'Controle quem pode consultar, testar e aprovar.',
    card('Pessoas', members, owner ? btn('invite', 'Convidar', 'alt tiny') : '') +
      card(
        'Atividade recente',
        data.activity
          .map((x) => row(h(x.event), h(x.actor) + ' · ' + h(x.target), '<small>' + date(x.at) + '</small>'))
          .join(''),
      ),
    '<div class="flex">' + btn('password', 'Alterar senha', 'alt') + btn('join', 'Usar convite') + '</div>',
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
  const prices = Object.entries(data.plans)
    .map(
      ([k, v]) =>
        `<div class="card stack"><div class="between"><h3>${v.name}</h3>${w.plan === k ? tag('Atual', 'good') : ''}</div><div class="price">${money(v.brl)} <small>por mês</small></div><p>${v.projects} projeto(s) · ${v.runs} análises · ${v.members} pessoa(s)</p>${canBuy && c.prices.includes(k) ? btn('pay', 'Escolher ' + v.name, 'alt', k) : ''}</div>`,
    )
    .join('')
  return [
    'Consumo do mês em UTC e limites de uso.',
    waiting +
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
      `<div class="grid">${prices}</div>`,
    owner && w.billing ? btn('portal', 'Abrir portal de cobrança') : '',
  ]
}
function showRun(r) {
  activeRun = r
  const { report } = r,
    s = analyze(report)
  const lines = [...report.rows].sort((a, b) => size(a.mask) - size(b.mask) || a.mask - b.mask)
  modal(
    r.title,
    `<div class="flex">${runStatus(s)}${tag(s.passed + ' / ' + s.count + ' estados válidos')}${tag(r.source === 'worker' ? 'Executor' : 'Importado')}</div>
  <code>● ${h(r.id)}</code><p>Referência de <strong>${report.expected} ${h(report.unit)}</strong>. ${h(date(r.at))}.</p>
  ${note(s.minimal.length ? 'Combinações mínimas · ' + s.minimal.map(code).join(', ') : s.status === 'failed-base' ? 'A base já violava a regra. Esta medição não abre uma nova regressão. Confira os estados intermediários.' : s.status === 'passed' ? 'As medições passaram para esta entrada.' : 'Revise a base e as medições inconclusivas.', s.minimal.length ? 'bad' : '')}
  <div>${report.branches.map((b, i) => row(String.fromCharCode(65 + i) + ' · ' + h(b), h(report.commits?.[i + 1]?.slice(0, 12)), tag(r.agents[i]))).join('')}</div>
  <h3>Sequências simuladas</h3><p>${s.rollout.failed} de ${s.rollout.total} com falha e ${s.rollout.unknown} inconclusivas. Cada etapa considera somente o conjunto ativo. O merge usa uma ordem fixa.</p>
  ${s.rollout.firstBad ? note(s.rollout.firstBad.sequence + ' · primeira divergência em ' + s.rollout.firstBad.group + ' com ' + s.rollout.firstBad.value, 'bad') : ''}
  ${s.rollout.firstGood ? note('Passou · ' + s.rollout.firstGood) : ''}
  ${table(
    ['Combinação', 'Valor medido', 'Resultado'],
    lines.map((x) => [
      code(x.mask),
      x.value ?? h(x.error),
      status(x.value === null ? 'incomplete' : x.value === report.expected ? 'passed' : 'failed'),
    ]),
  )}
  ${btn('download', 'Baixar relatório JSON', 'alt')}`,
    true,
  )
}
function ruleForm(r) {
  modal(
    r ? 'Nova versão da regra' : 'Nova regra',
    form(
      'rule',
      field('name', 'Regra', r?.name) +
        area('description', 'Motivo e comportamento esperado', r?.description, 3, false) +
        area('input', 'Entrada JSON', JSON.stringify(r?.input || { total: 1200 }, null, 2)) +
        `<div class="cols">${field('expected', 'Valor esperado', r?.expected ?? 1200, 'number')}${field('unit', 'Unidade', r?.unit || 'tokens')}</div>`,
      'Salvar para revisão',
      r?.id || '',
    ),
  )
}
function confirmAction(action, id, text) {
  modal('Confirmar alteração', form(action, '<p>' + h(text) + '</p>', 'Confirmar', id))
}
async function change(action, id) {
  if (action === 'login' || action === 'signup') return access(action === 'signup')
  if (action === 'logout') {
    await api('logout', {})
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
    dlg.close()
    dlg.replaceChildren()
    return
  }
  if (action === 'createToken' || action === 'rotateToken') {
    const current = data.mcpTokens.find(t => t.id === id)
    const details = current ?
      note('O token de ' + current.agent + ' será invalidado imediatamente. O acesso permanece igual.', 'warn') :
      field('agent', 'Identificador do agente', '', 'text', 'required maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]*"') +
      select('access', 'Acesso', [['read', 'Leitura'], ['coordinate', 'Coordenação']], 'read') +
      note('Leitura consulta o contexto. Coordenação também registra decisões, reserva tarefas e salva checkpoints.')
    return modal(current ? 'Trocar token' : 'Conectar agente', form(action, details +
      field('days', 'Validade em dias', 30, 'number', 'min="1" max="365" required'), 'Emitir token', id))
  }
  if (action === 'revokeToken') {
    const current = data.mcpTokens.find(t => t.id === id)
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
  if (action === 'schedule')
    return modal(
      'Executar sobre commits',
      form(
        'job',
        field('base', 'SHA completo da base') +
          area('heads', 'Um SHA completo por linha, seguido do nome do agente (opcional)', '', 5) +
          select('ruleId', 'Regra', [
            ['', 'Todas as aprovadas'],
            ...data.rules.filter((r) => r.status === 'approved').map((r) => [r.id, r.name]),
          ]) +
          note('Use de um a cinco commits disponíveis no clone do executor.'),
        'Colocar na fila',
      ),
    )
  if (action === 'import')
    return modal(
      'Importar medição',
      form(
        'import',
        field('report', 'Relatório da CLI', '', 'file', 'accept=".json,application/json" required') +
          select('ruleId', 'Associar regra', [
            ['', 'Sem vínculo'],
            ...data.rules.filter((r) => r.status === 'approved').map((r) => [r.id, r.name]),
          ]) +
          field('agents', 'Agentes na ordem das branches, separados por vírgula', '', 'text', '') +
          `<div class="cols">${field('totalCents', 'Criação · R$', '0', 'number', 'required step=".01" min="0"')}${field('repairCents', 'Correções · R$', '0', 'number', 'required step=".01" min="0"')}</div>` +
          note(
            'Esta importação envia o JSON para o espaço da equipe. Para análise local, use o laboratório.',
          ),
        'Importar e analisar',
      ),
    )
  if (action === 'run') return showRun(await api('run?p=' + pid + '&id=' + id))
  if (action === 'download') {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ ...activeRun.report, format: FORMAT }, null, 2)], { type: 'application/json' }),
    )
    a.download = 'counter-' + activeRun.id + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1500)
    return
  }
  if (action === 'prev' || action === 'more') {
    const next = Math.max(0, offset + (action === 'more' ? 60 : -60))
    if (next >= data.historyTotal) return flash('Última página.')
    el('history').innerHTML = recent(await api('history?p=' + pid + '&offset=' + next))
    offset = next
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
  if (action === 'resolve') {
    const eligible = await api('proofs?p=' + pid + '&issueId=' + id)
    const issue = data.analysis.find((i) => i.id === id)
    const canReview = owner && issue?.scope?.participants.every((x) => x.sha && !x.pr)
    return modal(
      'Comprovar correção',
      form(
        'resolve',
        note(
          issue.requiredSource === 'worker'
            ? 'É necessária uma nova prova do executor.'
            : 'A prova precisa cobrir os mesmos participantes na ordem original.',
        ) +
          field('runId', 'ID da execução aprovada (24 caracteres)') +
          eligible.map((x) => '<code>' + h(x.id) + ' · ' + date(x.at) + '</code>').join('') +
          (canReview ? link('reviewMapping', 'Revisar commits após rebase ou squash', id) : ''),
        'Vincular evidência',
        id,
      ),
    )
  }
  if (action === 'reviewMapping') {
    const runId = dlg.querySelector('[name="runId"]').value.trim()
    if (!/^[a-f0-9]{24}$/.test(runId)) throw Error('Informe o ID da nova execução.')
    const issue = data.analysis.find((i) => i.id === id)
    const proof = await api('run?p=' + pid + '&id=' + runId)
    const from = issue.scope.participants.map((x) => x.sha)
    const to = proof.scope?.participants.map((x) => x.sha)
    if (
      proof.summary.status !== 'passed' ||
      proof.scope?.base !== issue.scope.base ||
      !to ||
      to.length !== from.length ||
      to.some((x) => !x) ||
      proof.ruleId !== issue.protectedBy
    )
      throw Error('Escolha uma prova aprovada com a mesma regra, base e quantidade de mudanças.')
    const hidden = (key, value) => '<input type="hidden" name="' + key + '" value="' + h(value) + '">'
    return modal(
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
          hidden('lastRun', issue.lastRun) +
          hidden('runId', runId) +
          field(
            'reason',
            'Justificativa da equivalência (10 a 500 caracteres)',
            '',
            'text',
            'required minlength="10" maxlength="500"',
          ),
        'Confirmar correspondência',
        id,
      ),
      true,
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
            )) +
          '<p>Confira o total de hoje e o valor das renovações na Stripe antes de confirmar.</p>',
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
  if (Object.hasOwn(verbs, action)) confirmAction(action, id, verbs[action])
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
  let route = a
  const b = { ...values, project: pid }
  if (['approve', 'archive'].includes(a)) {
    route = 'decide'
    b.ruleId = id
    b.status = a === 'approve' ? 'approved' : 'archived'
  }
  if (a === 'map') {
    b.from = b.from.split(',')
    b.to = b.to.split(',')
  }
  if (['protect', 'resolve', 'map'].includes(a)) {
    route = 'regression'
    b.issueId = id
    b.action = a
  }
  if (['protect', 'rule'].includes(a)) b.input = JSON.parse(b.input)
  if (a === 'rule') {
    b.expected = Number(b.expected)
    b.supersedes = id
  }
  if (a === 'cancel') b.jobId = id
  if (a === 'job')
    b.heads = b.heads
      .trim()
      .split(/\n/)
      .map((v) => {
        const [sha, ...name] = v.trim().split(/\s+/)
        return { sha, agent: name.join(' ') }
      })
  if (a === 'settings') {
    for (const k of ['autoAI', 'blockAudit', 'requireRuns', 'parallel', 'removeKey'])
      b[k] = values[k] === 'on'
    for (const k of ['inputRate', 'outputRate']) b[k] = Math.round(Number(b[k]) * 100)
  }
  if (a === 'import') {
    if (b.report.size > 256 * 1024) throw Error('O limite do relatório é de 256 KB.')
    b.report = JSON.parse(await b.report.text())
    b.agents = b.agents.split(',').map((x) => x.trim())
    for (const k of ['totalCents', 'repairCents']) b[k] = Math.round(Number(b[k]) * 100)
  }
  if (a === 'role' || a === 'remove') {
    b.uid = id
    b.role = data.members.find((x) => x.uid === id)?.role === 'editor' ? 'viewer' : 'editor'
  }
  if (['createToken','rotateToken','revokeToken'].includes(a)) {
    route = 'mcp-token'
    b.action = { createToken: 'create', rotateToken: 'rotate', revokeToken: 'revoke' }[a]
    if (id) {
      b.id = id
      b.agent = data.mcpTokens.find(t => t.id === id).agent
    }
    if (a !== 'revokeToken') b.days = Number(b.days)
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
  if (route === 'mcp-token' && result.key)
    modal('Token de ' + result.agent, note('Copie agora para os segredos do cliente. O token só aparece aqui.') +
      '<pre>' + h(result.key) + '</pre>')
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
  if (a === 'import') showRun(result)
  await refresh()
  if (!dlg.open) flash('Alteração salva.')
}
function failure(e, f) {
  const msg = e instanceof SyntaxError ? 'JSON inválido. Revise os dados.' : e.message
  const box = f?.querySelector('.form-error') || (dlg.open ? el('modal-error') : null)
  if (box) box.textContent = msg
  else flash(msg, true)
}
dlg.addEventListener('close', () => {
  if (!dlg.open) dlg.replaceChildren()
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
  } finally {
    btn.disabled = false
    btn.textContent = text
  }
})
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
