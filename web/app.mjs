import {analyze,validate,letters,code,indices,sortedMasks,size,FORMAT,orderAnalysis} from '../lib/matrix.mjs'
import {prompt} from '../lib/agent.mjs'
// O painel e a página avulsa compartilham a mesma matriz. Um relatório fica só na memória.
export function mountLab(root,demo,report=null){
  const document=root.ownerDocument||root
  const window=document.defaultView
  const $=id=>root.querySelector('#'+id)
  const put=(id,v)=>$(id).textContent=v
  function fmt(n){
    if(n===null)return '—'
    if(typeof n==='number'||typeof n==='bigint')return n.toLocaleString('pt-BR')
    if(r?.contract?.type==='events')return n.steps?n.steps.length+' etapas':n.events.length+' eventos'
    return JSON.stringify(n)
  }
  const list=(parent,tag,text,cl='')=>{
    const elem=document.createElement(tag)
    elem.className=cl
    if(text!==null)elem.textContent=text
    parent.append(elem)
    return elem
  }
  const titles=['Streaming','Roteamento','Créditos','Rastreamento','Modelo']
  const descriptions=['Emite totais parciais','Encaminha eventos parciais','Soma o valor de cada evento','Adiciona um ID de rastreio','Inclui o nome do modelo']
  if(report) report=validate(report)
  let imported=report, batch=true, version=0, selected=7, r, result, rows
  function initialMask(s){
    return s.status.endsWith('-base')?0:s.minimal[0]??s.failed[0]??s.unknown[0]??s.count-1
  }
  function metric(m){
    if(!result.metrics) return rows[m].value
    const measured=result.metrics[m]
    return measured.reason?null:measured.value
  }
  function metricLabel(m){return fmt(metric(m))+(r.contract?.type==='events'?'':' '+r.unit)}
  const kind=m=>metric(m)===null?'na':result.failed.includes(m)?'bad':'good'
  const symbols={good:'✓',bad:'×',na:'?'}
  const errors={merge:'O Git não conseguiu integrar as mudanças.',probe:'O teste não gerou um número válido.',unstable:'Medição instável. Repita o ensaio.',environment_mismatch:'Ambiente incompatível.',insufficient_samples:'Amostras insuficientes.',not_selected:'Fora da amostra. Repita com cobertura exaustiva.'}
  function select(mask){
    selected=mask
    root.querySelectorAll('.choice').forEach((b,i)=>b.setAttribute('aria-pressed',!!(mask&(1<<i))))
    root.querySelectorAll('.cell').forEach(b=>b.setAttribute('aria-pressed',Number(b.dataset.mask)===mask))
    root.querySelectorAll('.phase').forEach(b=>b.setAttribute('aria-pressed',Number(b.dataset.mask)===mask))
    put('all',mask===r.rows.length-1?'Usar base':'Ativar todas')
    const k=kind(mask),v=metric(mask), d=typeof r.expected==='number'&&typeof v==='number'?BigInt(v)-BigInt(r.expected):null
    put('status',k==='na'?'Inconclusivo':k==='good'?'Passou':'Divergiu')
    $('status').className='pill '+k
    put('group',code(mask))
    put('value',fmt(v))
    $('value').className=fmt(v).length>10?'long':''
    put('unit',r.contract?.type==='events'?'':r.unit)
    put('delta',k==='na'?'Sem medição':k==='good'?'Dentro do esperado':d===null?'Fora do esperado':(d>0n?'+':'')+fmt(d)+' vs. esperado')
    $('delta').className=k==='bad'?'loss':''
    if(!imported){
      draw()
      put('note', k==='bad'?'Os três eventos informam totais acumulados. Somar 400 + 900 + 1.200 duplica parte do consumo.':
        batch&&(mask&8)&&(mask&3)===3?'O lote D repassou só o último evento. Desative D para verificar se o cálculo continua correto sem essa proteção.':
        (mask&3)!==3?'Só o total final chegou à cobrança. Os eventos parciais precisam de A e B para chegar ao cálculo.':
        version&&(mask&4)?'A correção desconta apenas o aumento entre eventos. Os débitos foram 400 + 500 + 300 tokens.':
        'O cálculo conserva o último total de cada geração. Os valores parciais são substituídos pelo total final.')
    } else {
      $('graph').replaceChildren()
      const table=list($('graph'),'div',null,'table')
      const addRow=(label,value)=>{const row=list(table,'div',null);list(row,'span',label); list(row,'b',value)}
      if(result.metrics){
        const m=result.metrics[mask],p=r.expected
        addRow('Base',metricLabel(0))
        addRow(code(mask),m.compared?m.value+' de '+m.compared+' px':metricLabel(mask))
        if(m.p50!==undefined){
          addRow('p50 / p95 / p99',[m.p50,m.p95,m.p99].map(fmt).join(' / ')+' ms')
          addRow('Dispersão',fmt(m.spreadPct)+'%')
        }
        if(m.bounds)addRow('Região','('+m.bounds.x+', '+m.bounds.y+') · '+m.bounds.width+' × '+m.bounds.height+' px')
        if(m.samples!==undefined)addRow('Amostras',m.samples)
        addRow('Custo',m.costMs===undefined?'—':fmt(m.costMs)+' ms')
        put('note',m.reason?(errors[m.reason]||m.reason):p.budgetMs?'O custo inclui o aquecimento. O limite vale em cada repetição.':'Comparação com a referência aprovada, descontando as máscaras.')
        return
      }
      const first=result.deviations?.find(d=>d.mask===mask)
      if(first){
        addRow('Esperado',first.expected)
        addRow('Observado',first.observed)
        for(const position of first.positions){
          const e=v.events[position-1]
          addRow('Evento '+position,e.name+' · +'+e.at+' ms'+(e.id?' · '+e.id:'')+(e.from?' · '+e.from+' → '+e.to:''))
        }
        put('note',first.reason==='missing'?'Captura encerrada sem todas as observações obrigatórias.':'Primeiro desvio da captura. A sequência mostra as posições que comprovam a diferença.')
        return
      }
      addRow('Esperado',fmt(r.expected))
      addRow('Base',fmt(metric(0)))
      for(const i of indices(mask)) addRow('Sem '+letters[i],fmt(metric(mask^(1<<i))))
      put('note',v===null?(errors[rows[mask].error]||rows[mask].error):result.minimal.includes(mask)?'Esta combinação divergiu e todos os seus subconjuntos passaram.':'A referência vale para esta entrada. Mude a seleção para comparar os resultados.')
    }
  }
  function draw(){
    if(!r||imported)return
    const partial=(selected&3)===3&&!(batch&&(selected&8))
    const measured=kind(selected)==='bad'?[400,1300,2500]:partial?[400,900,1200]:[0,0,1200]
    const normal=partial?[400,900,1200]:[0,0,1200]
    const w=Math.max(245,Math.floor($('graph').getBoundingClientRect().width))
    const h=w>470?218:201
    const y=v=>h-48-(h-75)*(v/2500)
    const width=Math.min(102,w*.21)
    let svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="Débito acumulado por etapa em tokens. '+measured.map(fmt).join(', ')+'. Esperado ao final, 1.200.">'
    const label=(x,Y,s,color='#bcbcbc',anchor='middle',bold=500)=>'<text x="'+x+'" y="'+Y+'" text-anchor="'+anchor+'" fill="'+color+'" font-size="'+(w<420?12:13)+'" font-weight="'+bold+'">'+s+'</text>'
    const line=(Y,color,dash='')=>'<path d="M0 '+Y+' H'+w+'" stroke="'+color+'" stroke-dasharray="'+dash+'"/>'
    svg+=line(y(2500),'#363636','3 4')+line(y(0),'#dce4e0')+line(y(1200),'#444444','3 4')
    measured.forEach((v,i)=>{
      const cx=Math.round(w*(i+.5)/3)
      const rect=(from,to,fill)=>'<rect x="'+(cx-width/2)+'" y="'+y(to)+'" width="'+width+'" height="'+(y(from)-y(to))+'" rx="4" fill="'+fill+'"/>'
      if(v>normal[i])svg+=rect(0,v,'#ff7529')
      svg+=rect(0,normal[i],'#8c8c8c')
      svg+=label(cx,y(v)-9,fmt(v),v>normal[i]?'#ff934f':'#ededed','middle',700)
      svg+=label(cx,h-30,['Parcial 1','Parcial 2','Final'][i])
    })
    const legend=(x,color,str)=>'<rect x="'+x+'" y="'+(h-11)+'" width="9" height="9" rx="2" fill="'+color+'"/>'+label(x+15,h-3,str,'#bcbcbc','start')
    svg+=legend(2,'#8c8c8c','Total repassado')+legend(130,'#ff7529','Débito excedente')
    $('graph').innerHTML=svg+'</svg>'
  }
  function render(){
    r=imported||demo[version+(batch?2:0)]
    $('alt').hidden=!!imported
    put('alt',batch?'Trocar D por rastreamento':'Trocar D por consolidação em lote')
    result=analyze(r)
    rows=[...r.rows].sort((a,b)=>a.mask-b.mask)
    const n=r.branches.length
    $('notice').hidden=true
    $('variants').hidden=!!imported
    $('reset').hidden=!imported
    $('before').setAttribute('aria-pressed',version===0)
    $('after').setAttribute('aria-pressed',version===1)
    put('mode',imported?(imported===report?'Relatório do projeto':'Relatório local')+' · '+n+' mudanças':'Exemplo de cobrança · Dados sintéticos')
    put('title',imported?r.rule:'Cobrança por geração')
    const p=r.expected
    put('summary',result.metrics?(p.budgetMs?'p'+p.percentile+' ≤ '+fmt(p.budgetMs)+' ms':'Até '+p.maxChanged+' px alterados')+' · '+p.environment.platform+' · revisão '+r.ruleRevision:
      r.contract?.type==='events'?fmt(r.expected)+' · relógio relativo em ms · revisão '+r.ruleRevision:
      imported?'Valor esperado de '+fmt(r.expected)+' '+r.unit+' em cada combinação.'+(r.contract?' Revisão '+r.ruleRevision:''):'Uma resposta gerou 1.200 tokens. Quantos o app descontou?')
    put('measuredLabel',imported?'Medição':'Débito observado')
    $('choices').replaceChildren()
    r.branches.forEach((name,i)=>{
      const el=list($('choices'),'button',null,'choice')
      list(el,'span',letters[i],'letter')
      const txt=list(el,'span',null,'branch-label')
      list(txt,'b',imported?name:batch&&i===3?'Consolidação em lote':titles[i])
      list(txt,'small',imported?'Isolada · '+metricLabel(1<<i):version&&i===2?'Soma apenas os incrementos':batch&&i===3?'Só repassa o último total por geração':descriptions[i])
      list(el,'span',null,'toggle')
      el.onclick=()=>select(selected^(1<<i))
    })
    put('matrix-title',result.unknown.length?(result.count-result.unknown.length)+' de '+result.count+' combinações medidas':result.count+' combinações testadas')
    $('legend').replaceChildren()
    const tally=(count,one,many)=>count+' '+(count===1?one:many)
    list($('legend'),'span',tally(result.passed,'passou','passaram'))
    list($('legend'),'span',tally(result.failed.length,'divergiu','divergiram'),'miss')
    if(result.unknown.length)list($('legend'),'span',tally(result.unknown.length,'incerta','incertas'),'uncertain')
    $('grid').replaceChildren()
    for(let k=0;k<=n;k++){
      const group=list($('grid'),'section',null)
      list(group,'i',k===0?'Base':k+' '+(k===1?'PR':'PRs'))
      const cells=list(group,'div',null,'cells')
      for(const m of sortedMasks(n).filter(m=>size(m)===k)){
        const b=list(cells,'button',null,'cell '+kind(m))
        list(b,'span',symbols[kind(m)])
        list(b,'code',code(m))
        b.dataset.mask=m
        b.title=code(m)+' · '+(metric(m)===null?'Inconclusivo':metricLabel(m))
        b.setAttribute('aria-label',b.title+' · '+({good:'Passou',bad:'Divergiu',na:'Inconclusivo'})[kind(m)])
        b.onclick=()=>select(m)
      }
    }
    const s=result, first=s.minimal[0], clear=s.status==='passed'
    $('icon').className='icon '+(clear?'':'bad')
    put('icon',clear?'✓':s.failed.length?'!':'?')
    put('finding',clear?'Todas as combinações passaram':s.status==='failed-base'?(s.finalPassed?'A base diverge e a combinação final passa':'A base já diverge'):s.status==='unknown-base'?'A base não pôde ser medida':first!==undefined?
       (s.minimal.length===1?'Conjunto mínimo · ':'Conjuntos mínimos · ')+s.minimal.map(code).join(', '):s.pending.length?'Mínimo pendente · '+s.pending.map(x=>code(x.mask)).join(', '):'Faltam medições confiáveis')
    if(!imported){
      put('detail',version?'O cálculo usa a diferença entre totais consecutivos da mesma geração. O teste original foi mantido.':
        batch?'A, B e C juntas descontaram 1.300 tokens a mais. D escondeu a falha no teste com as cinco branches ativas.':
        'As cinco branches passaram sozinhas e os dez pares também. A falha apareceu ao juntar streaming, roteamento e créditos.')
    }else{
      const skipped=s.skipped||[], details=[]
      if(skipped.length)details.push('Cobertura parcial. Estados fora da amostra — '+skipped.map(code).join(', ')+'. Repita com cobertura exaustiva.')
      if(clear)details.push('A conclusão vale apenas para a regra informada e a ordem usada.')
      else if(s.status.endsWith('base'))details.push('Revise a referência e a medição da base antes de atribuir uma divergência às branches.')
      else{
        if(s.largest.length)details.push('Maiores grupos em que todos os subconjuntos passaram — '+s.largest.map(code).join(', ')+'.')
        if(s.pending.length)details.push(s.pending.map(x=>code(x.mask)+' · falta '+x.missing.map(m=>code(m.mask)+' ('+(errors[m.error]||m.error)+')').join(', ')).join('. '))
        else if(s.unknown.length>skipped.length)details.push('Há medições inconclusivas. Revise os erros da CLI.')
        else if(!skipped.length)details.push('A seleção mostra quais mudanças interagem nesta regra.')
      }
      put('detail',details.join(' '))
    }
    $('next').hidden=!!imported&&first===undefined
    put('next',imported?'Selecionar mínimo':version?'Ver original':'Ver correção')
    $('next').onclick=()=>{if(imported)select(first);else{version=1-version;selected=7;render()}}
    buildRoutes()
    select(selected)
  }
  function buildRoutes(){
    const {rollout:o}=result
    put('counts',o.failed+' de '+o.total+' com divergência'+(o.unknown?' · '+o.unknown+' inconclusivas':''))
    put('rolloutText',result.finalPassed&&o.failed?'A versão completa passou, mas algumas ordens falham no caminho. Selecione uma etapa para ver a medição.':
      o.passed===o.total?'Todas as ordens passaram nesta simulação. Selecione uma etapa para ver a medição.':
      o.failed===o.total?'Todas as ordens passam por uma combinação que divergiu. Selecione uma etapa para ver a medição.':
      'Selecione uma etapa para ver a medição de cada grupo.')
    $('routes').replaceChildren()
    function route(seq,label,parent=$('routes')){
      const el=list(parent,'div',null,'sequence')
      list(el,'strong',label)
      let mask=0
      for(const letter of seq.split(' → ')){
        mask |= 1<<letters.indexOf(letter)
        const m=mask
        const b=list(el,'button',null,'phase '+kind(m))
        b.dataset.mask=m
        list(b,'b','+'+letter)
        list(b,'span',fmt(metric(m)))
        b.title=code(m)+' · '+metricLabel(m)
        b.setAttribute('aria-label',b.title+' · '+({good:'Passou',bad:'Divergiu',na:'Inconclusivo'})[kind(m)])
        b.onclick=()=>select(m)
      }
    }
    if(o.firstBad)route(o.firstBad.sequence,'Divergiu')
    if(o.firstGood)route(o.firstGood,'Passou')
    const {simulated,executed,plans}=orderAnalysis(r)
    const menu=$('order-list')
    menu.replaceChildren()
    $('preview-route').replaceChildren()
    list(menu,'option','Escolha uma ordem').value=''
    for(const item of simulated){
      const label=[...item.order].join(' → ')+' · '+orderStatus[item.status]+' · até '+item.estimate+' medições'
      list(menu,'option',label).value=item.order
    }
    menu.value=''
    menu.onchange=()=>{
      const current=simulated.find(item=>item.order===menu.value)
      $('preview-route').replaceChildren()
      if(current)route([...current.order].join(' → '),orderStatus[current.status],$('preview-route'))
      select(selected)
    }
    buildMerges(executed,plans)
  }
  const orderStatus = {
    passed: 'Passou',
    failed: 'Divergiu',
    incomplete: 'Inconclusiva',
    unknown: 'Sem medição',
  }
  function buildMerges(executed, plans) {
    const parent = $('merge-list')
    const proof = $('merge-proof')
    parent.replaceChildren()
    proof.replaceChildren()
    proof.hidden = !executed.length
    put(
      'merge-count',
      executed.length ? executed.length + ' de ' + result.rollout.total + ' executadas' : 'Sem execução',
    )
    put(
      'merge-assumptions',
      executed.length
        ? 'O relatório registra merges sobre commits fixos e uma medição independente por etapa, incluindo a base. Ordem por resultado, número de divergências e lacunas, depois tempo local. Selecione uma etapa para conferir a evidência.'
        : 'Este relatório contém apenas a matriz. Use --order auto na CLI para medir uma sequência em cópias descartáveis.',
    )
    $('rollback-section').hidden = !plans.length
    for (const id of [
      'rollback-list',
      'rollback-proof',
      'rollback-policy',
      'rollback-summary',
      'rollback-count',
    ])
      $(id).replaceChildren()
    $('rollback-goal').onchange = null
    if (!plans.length) $('rollback-goal').replaceChildren()
    if (!executed.length) return
    const entries = new Map()
    const labels = {
      conflict: 'Conflito',
      blocked: 'Não executada',
      merge: 'Erro de merge',
      revert: 'Erro de reversão',
      irreversible: 'Irreversível',
      not_merged: 'Sem merge individual',
      unstable: 'Instável',
      probe: 'Erro de medição',
      timeout: 'Tempo esgotado',
    }
    const display = (step) =>
      step.status === 'unknown'
        ? labels[step.reason] || 'Inconclusiva'
        : r.contract?.type === 'json'
          ? orderStatus[step.status]
          : fmt(step.reading ?? step.value)
    const name = (seq, i) => (i ? [...seq.order.slice(0, i)].join(' → ') : 'Base')
    function describeStep(proof, heading, step) {
      proof.replaceChildren()
      const title = list(proof, 'div', null, 'row')
      list(title, 'strong', heading)
      list(title, 'span', orderStatus[step.status], 'merge-state ' + step.status)
      const observed = step.reading ?? step.value
      const desc = step.reason
        ? (labels[step.reason] || errors[step.reason] || 'Medição inconclusiva') + ' · ' + step.reason
        : 'Medição · ' + fmt(observed) + (typeof observed === 'number' ? ' ' + r.unit : '')
      list(proof, 'p', desc + ' · Simulação · ' + orderStatus[step.simulated])
      if (step.maskedBy)
        list(
          proof,
          'p',
          step.maskedBy + ' mascarou a divergência anterior. A sequência continua reprovada.',
          'merge-alert',
        )
      if (step.different)
        list(proof, 'p', 'O resultado medido difere do valor usado na simulação.', 'merge-alert')
      if (step.reopened)
        list(
          proof,
          'p',
          'A regra falhou ao retirar ' +
            step.letter +
            '. O plano continua reprovado mesmo se a próxima etapa passar.',
          'merge-alert',
        )
    }
    function show(id, focus) {
      const { seq, i } = entries.get(id)
      const step = seq.steps[i]
      for (const [key, entry] of entries) entry.link.setAttribute('aria-current', key === id ? 'step' : 'false')
      describeStep(proof, 'Etapa ' + i + ' · ' + name(seq, i), step)
      if (step.dependency) {
        const other = entries.get(step.dependency.evidence)
        const message = {
          conflict: 'Conflito em uma das ordens',
          tree: 'Árvores Git diferentes',
          value: 'Medições diferentes para o mesmo conjunto',
        }[step.dependency.cause]
        const compare = list(
          proof,
          'a',
          message + ' · Comparar com ' + name(other.seq, other.i),
          'merge-compare',
        )
        compare.href = '#merge-proof'
        compare.onclick = (event) => {
          event.preventDefault()
          show(step.dependency.evidence, true)
        }
      }
      gitDetails(proof, step, focus)
    }
    function gitDetails(proof, step, focus) {
      const meta = list(proof, 'dl', null, 'merge-meta')
      for (const [label, value] of [
        [step.mask ? 'Origem' : 'Base', step.source],
        ['Merge alvo', step.target],
        [step.letter ? 'Reversão' : 'Commit', step.commit],
        ['Árvore', step.tree],
        ['Evidência', step.evidence],
      ]) {
        if (!value) continue
        list(meta, 'dt', label)
        list(meta, 'dd', value)
      }
      const jump = list(proof, 'button', 'Ver ' + code(step.mask) + ' na matriz', 'btn outline')
      jump.onclick = () => {
        select(step.mask)
        root.querySelector('.cell[data-mask="' + step.mask + '"]')?.focus()
      }
      if (focus) proof.focus()
    }
    let first
    for (const [index, seq] of executed.entries()) {
      const article = list(parent, 'article', null, 'merge-run')
      const title = list(article, 'div', null, 'row')
      list(title, 'strong', index + 1 + ' · ' + name(seq, seq.order.length))
      list(
        title,
        'span',
        orderStatus[seq.status] + ' · ' + fmt(seq.elapsedMs) + ' ms',
        'merge-state ' + seq.status,
      )
      const track = list(article, 'div', null, 'merge-track')
      for (const [i, step] of seq.steps.entries()) {
        const link = list(track, 'a', null, 'merge-step ' + step.status)
        link.href = '#merge-proof'
        link.dataset.evidence = step.evidence
        const label = i ? '+' + seq.order[i - 1] : 'Base'
        list(link, 'b', label)
        list(link, 'span', display(step))
        link.setAttribute(
          'aria-label',
          name(seq, i) + ' · ' + orderStatus[step.status] + ' · ' + display(step) + '. Ver evidência',
        )
        link.onclick = (event) => {
          event.preventDefault()
          show(step.evidence, true)
        }
        entries.set(step.evidence, { seq, i, link })
        if (step.status !== 'passed') first ??= step.evidence
        if (step.maskedBy)
          list(
            article,
            'p',
            step.maskedBy + ' mascarou a falha em ' + code(seq.steps[i - 1].mask) + '.',
            'merge-alert',
          )
      }
      if (seq.steps.some((step) => step.dependency))
        list(
          article,
          'p',
          'Há diferenças entre ordens para o mesmo conjunto. Confira as etapas.',
          'merge-alert',
        )
      if (seq.steps.some((step) => step.different))
        list(article, 'p', 'Há medições diferentes da simulação.', 'merge-alert')
    }
    show(first || executed[0].steps.at(-1).evidence, false)
    if (plans.length) buildRollbacks(plans, display, describeStep, gitDetails, show)
  }
  function buildRollbacks(plans, display, describeStep, gitDetails, showMerge) {
    const parent = $('rollback-list')
    const proof = $('rollback-proof')
    const menu = $('rollback-goal')
    const previous = menu.value ? Number(menu.value) : undefined
    const full = r.rows.length - 1
    const path = (order) => [...order].join(' → ')
    const goals = [...new Set(plans.map((plan) => plan.goal))].sort((a, b) => size(b) - size(a) || a - b)
    menu.replaceChildren()
    for (const goal of goals) {
      const label = 'Retirar ' + code(full ^ goal) + ' · ' + (goal ? 'manter ' + code(goal) : 'voltar à base')
      list(menu, 'option', label).value = String(goal)
    }
    menu.value = String(goals.includes(previous) ? previous : goals[0])
    const fixed = plans[0].irreversible
    put(
      'rollback-policy',
      fixed
        ? 'Irreversíveis por declaração · ' + [...fixed].join(', ')
        : 'Nenhuma mudança declarada irreversível.',
    )
    function renderGoal() {
      parent.replaceChildren()
      const choices = plans.filter((plan) => plan.goal === Number(menu.value))
      const best = choices[0].recommendation
      const passed = choices.filter((plan) => plan.status === 'passed').length
      put('rollback-count', passed + ' de ' + choices.length + ' com aprovação')
      put(
        'rollback-summary',
        best
          ? 'Plano aprovado · entregar ' + path(best.order) + ' e retirar ' + path(best.rollback) + '.'
          : 'Sem plano aprovado para esta retirada. Ensaie uma correção direta antes de tentar novamente.',
      )
      $('rollback-summary').className = best ? '' : 'merge-alert'
      const buttons = new Map()
      function selectWithdrawal(plan, index, focus) {
        const step = plan.steps[index]
        for (const [key, button] of buttons)
          button.setAttribute('aria-current', key === step.evidence ? 'step' : 'false')
        const heading = 'Entrega ' + plan.order + ' · retirada ' + path(plan.rollback.slice(0, index + 1))
        describeStep(proof, heading, step)
        const prior = index ? plan.steps[index - 1] : plan.delivery.steps.at(-1)
        list(
          proof,
          'p',
          'Etapa anterior · ' +
            display(prior) +
            ' · ' +
            (step.commit ? 'Conjunto medido' : 'Conjunto previsto') +
            ' · ' +
            code(step.mask),
        )
        gitDetails(proof, step, focus)
      }
      let first
      for (const plan of choices) {
        const article = list(parent, 'article', null, 'merge-run')
        const title = list(article, 'div', null, 'row')
        list(title, 'strong', path(plan.order) + ' · retirar ' + path(plan.rollback))
        list(
          title,
          'span',
          orderStatus[plan.status] + ' · ' + fmt(plan.elapsedMs) + ' ms',
          'merge-state ' + plan.status,
        )
        const tracks = list(article, 'div', null, 'rollback-tracks')
        const delivery = list(tracks, 'div', null, 'merge-track')
        const withdrawal = list(tracks, 'div', null, 'merge-track')
        function button(parent, step, label, kind) {
          const el = list(parent, 'button', null, 'plan-step ' + kind + ' ' + step.status)
          list(el, 'b', label)
          list(el, 'span', display(step))
          el.dataset.evidence = step.evidence
          const action = step.letter
            ? 'Retirar ' + step.letter
            : label === 'Base'
              ? label
              : 'Integrar ' + label.slice(1)
          el.setAttribute(
            'aria-label',
            action + ' · ' + orderStatus[step.status] + ' · ' + display(step) + '. Ver evidência',
          )
          return el
        }
        for (const [index, step] of plan.delivery.steps.entries()) {
          const label = index ? '+' + plan.order[index - 1] : 'Base'
          button(delivery, step, label, 'delivery-step').onclick = () => showMerge(step.evidence, true)
        }
        for (const [index, step] of plan.steps.entries()) {
          const el = button(withdrawal, step, '−' + step.letter, 'rollback-step')
          el.onclick = () => selectWithdrawal(plan, index, true)
          buttons.set(step.evidence, el)
          if (step.status !== 'passed') first ??= { plan, index }
          if (step.reopened)
            list(article, 'p', 'Falha ao retirar ' + step.letter + ' · ' + code(step.mask), 'merge-alert')
        }
        if (plan.delivery.status !== 'passed')
          list(
            article,
            'p',
            'Entrega · ' +
              orderStatus[plan.delivery.status] +
              '. Retirada · ' +
              orderStatus[plan.withdrawal] +
              '.',
            'merge-alert',
          )
      }
      selectWithdrawal(first?.plan ?? choices[0], first?.index ?? 0, false)
    }
    menu.onchange = renderGoal
    renderGoal()
  }
  $('alt').onclick=()=>{batch=!batch;render()}
  $('all').onclick=()=>select(selected===r.rows.length-1?0:r.rows.length-1)
  $('after').onclick=()=>{version=1;render()}
  $('before').onclick=()=>{version=0;render()}
  $('reset').onclick=()=>{imported=null;selected=7;batch=true;version=0;render()}
  $('how').onclick=()=>{$('instructions').value=prompt;put('copy','Copiar prompt');$('guidance').showModal();$('close').focus()}
  $('close').onclick=()=>$('guidance').close()
  $('copy').onclick=async()=>{
    try{await window.navigator.clipboard.writeText(prompt);put('copy','Copiado')}
    catch{$('instructions').select();put('copy',document.execCommand('copy')?'Copiado':'Selecione e copie')}
  }
  $('export').onclick=()=>{
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([JSON.stringify(r,null,2)],{type:'application/json'}))
    a.download=imported?'relatorio.json':version?'corrigido.json':'original.json'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),1000)
  }
  $('import').onclick=()=>$('file').click()
  $('file').onchange=async()=>{
    const f=$('file').files[0]
    if(!f)return
    try{
      if(f.size>256*1024)throw Error('O tamanho máximo é 256 KB.')
      const data=validate(JSON.parse(await f.text()))
      const s=analyze(data)
      imported=data.contract?data:{...data,format:FORMAT}
      selected=initialMask(s)
      render()
    }catch(e){put('notice',e instanceof SyntaxError?'Não foi possível ler o JSON.':e.message);$('notice').hidden=false}
    $('file').value=''
  }
  if(report)selected=initialMask(analyze(report))
  render()
  window.addEventListener('resize',draw)
  return ()=>window.removeEventListener('resize',draw)
}

if(typeof document!=='undefined'&&document.getElementById('standalone-lab')){
  mountLab(document,await fetch('/demo.json').then(response=>response.json()))
}
