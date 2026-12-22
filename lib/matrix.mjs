import { usesProfile, profileMetric } from './profiles.mjs'
import { STRUCTURED, matches, validateContract, validateValue, validError } from './measurement.mjs'
import { eventDifference } from './events.mjs'
import { validateSequences, compareSequences } from './sequences.mjs'
// Define uma única regra determinística por relatório. Não recebe comandos ou código.
export const FORMAT = 'counter/1'
export const letters = 'ABCDE'
export const indices = (mask, n = 5) => Array.from({length:n},(_,i)=>i).filter(i=>mask & (1<<i))
export const code = m => indices(m).map(i=>letters[i]).join('+') || 'Base'
export const size = m => indices(m).length
export const sortedMasks = n => Array.from({length:1<<n},(_,i)=>i).sort((a,b)=>size(a)-size(b)||a-b)
const subset = (part,set) => (part & set) === part
function ensure(c, why){ if(!c) throw new TypeError(why) }
const title = (v,limit) => typeof v === 'string' && v.length <= limit && v.trim().length && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(v)
export function validate(r) {
  ensure(r && (r.format===FORMAT || r.format==='contraprova/1' || r.format===STRUCTURED), 'Esperado um relatório '+FORMAT+'.')
  ensure(title(r.rule,160) && title(r.unit,24), 'Regra ou unidade inválida.')
  if(r.format===STRUCTURED){
    ensure(typeof r.ruleRevision==='string' && /^[a-f0-9]{64}$/.test(r.ruleRevision), 'Revisão da regra inválida.')
    validateContract(r.contract,r.expected)
  }else{
    ensure(r.contract===undefined && r.ruleRevision===undefined, 'Contrato incompatível com o formato legado.')
    ensure(Number.isSafeInteger(r.expected), 'O valor de referência deve ser inteiro.')
  }
  ensure(Array.isArray(r.branches) && r.branches.length>=1 && r.branches.length<=5 &&
         r.branches.every(x=>title(x,72)) && new Set(r.branches).size===r.branches.length,
         'Informe de uma a cinco branches diferentes.')
  const count = 1 << r.branches.length
  ensure(Array.isArray(r.rows)&&r.rows.length===count, 'A matriz deve incluir uma linha por combinação, inclusive a base.')
  const found = new Set()
  const profile=usesProfile(r.contract)
  if(profile && r.repeat!==undefined) ensure(Number.isInteger(r.repeat) && r.repeat>=1 && r.repeat<=5,'Repetições inválidas.')
  const projected = profile || r.contract?.type==='events' ? [] : null
  for (const row of r.rows) {
    ensure(row && Number.isInteger(row.mask) && row.mask >= 0 && row.mask < count && !found.has(row.mask),
           'Há uma combinação repetida ou inválida.')
    found.add(row.mask)
    if(row.value===null){
      ensure(row.error==='not_selected'||validError(row.error,r.contract), 'Erro de medição inválido.')
      projected?.push({mask:row.mask,value:null,error:row.error})
    }else{
      ensure(row.error===undefined || (!r.contract && row.error===null), 'Medição com valor e erro simultâneos.')
      if(r.contract){
        const value=validateValue(row.value,r.contract,r.expected,r.repeat??1)
        projected?.push({mask:row.mask,value})
      }else ensure(Number.isSafeInteger(row.value), 'Uma linha tem valor inválido. Use inteiro ou sinalize o erro.')
    }
  }
  const evidence=r.sequences===undefined ? null : {sequences:validateSequences(r)}
  if(!projected) return evidence ? {...r,...evidence} : r
  // A mesma projeção protege a reexportação local e a ingestão pelo servidor.
  const {format,rule,unit,expected,contract,ruleRevision,branches,commits,repeat}=r
  return {format,rule,unit,expected,contract,ruleRevision,branches,rows:projected,
    ...(commits!==undefined && {commits}),...(repeat!==undefined && {repeat}),...evidence}
}
export function orderAnalysis(report){return compareSequences(validate(report))}
// Preservar a evidência e o custo. Na análise, uma medição sem confiança
// tem o mesmo efeito de uma linha ausente, inclusive nas ordens e nos mínimos.
function classify(rows,report){
  if(!usesProfile(report.contract)) return {rows}
  const metrics=rows.map(row=>row.value===null?{reason:row.error}:profileMetric(row.value,report))
  const effective=rows.map((row,i)=>metrics[i].reason ? {mask:row.mask,value:null,error:metrics[i].reason} : row)
  return {rows:effective,metrics}
}
// Avalia as ordens de ativação na tabela já medida. Não repete merges em outra ordem.
export function rollout(rows,expected,n,contract) {
  if(contract?.type==='events' || usesProfile(contract)){
    validateContract(contract,expected)
    rows=rows.map(row=>row.value===null ? row : {...row,value:validateValue(row.value,contract,expected)})
  }
  const result=classify(rows,{expected,contract})
  const passed = result.metrics ? result.metrics.map(m=>m.passed===true) : rows.map(row=>matches(row.value,{expected,contract}))
  return simulate(result.rows,n,passed)
}
function simulate(rows,n,passed){
  const summary={total:0,passed:0,failed:0,unknown:0,firstGood:null,firstBad:null}
  const visit=(m,order,divergedAt,incomplete)=>{
    if(rows[m].value===null) incomplete=true
    else if(!passed[m] && divergedAt===null) divergedAt=m
    if(order.length===n){
      summary.total++
      const sequence=order.join(' → ')
      if(divergedAt!==null){
        summary.failed++
        summary.firstBad??={sequence,group:code(divergedAt),value:rows[divergedAt].value}
      }else if(incomplete) summary.unknown++
      else {summary.passed++; summary.firstGood??=sequence}
      return
    }
    for(let i=0;i<n;i++) if(!(m&(1<<i))) visit(m|(1<<i),[...order,letters[i]],divergedAt,incomplete)
  }
  visit(0,[],null,false)
  return summary
}
export function analyze(r){
  r=validate(r)
  const n = r.branches.length
  const {rows,metrics} = classify([...r.rows].sort((a,b)=>a.mask-b.mask),r)
  const masks = sortedMasks(n)
  const deviations=[]
  const passed = rows.map(row=>{
    if(metrics) return metrics[row.mask].passed===true
    if(r.contract?.type!=='events' || row.value===null) return matches(row.value,r)
    const first=eventDifference(row.value,r.expected)
    if(first) deviations.push({mask:row.mask,...first})
    return first===null
  })
  const pass = m => passed[m]
  const unknown = masks.filter(m=>rows[m].value===null)
  const skipped = unknown.filter(m=>rows[m].error==='not_selected')
  const fail = masks.filter(m=>rows[m].value!==null && !pass(m))
  // Todas as partes próprias têm de passar. Nunca presumir monotonicidade.
  const minimal = !pass(0) ? [] : fail.filter(m=>masks.every(p=>p===m || !subset(p,m) || pass(p)))
  // Uma falha própria já descarta a minimalidade, mesmo se outra parte for incerta.
  const pending = !pass(0) ? [] : fail
    .filter(m=>!fail.some(p=>p!==m && subset(p,m)))
    .map(mask=>({mask,missing:unknown.filter(p=>subset(p,mask)).map(p=>({mask:p,error:rows[p].error}))}))
    .filter(p=>p.missing.length)
  const green = masks.filter(m=>masks.every(p=>!subset(p,m)||pass(p)))
  const maxSize = green.length ? size(green.at(-1)) : -1
  const largest = green.filter(m=>size(m)===maxSize && m>0)
  const status = rows[0].value===null ? 'unknown-base' : !pass(0) ? 'failed-base' :
    fail.length ? 'failed' : unknown.length ? 'incomplete' : 'passed'
  const finalPassed = pass((1<<n)-1)
  // A comparação explica a origem da divergência. A aprovação ainda exige todos os estados.
  const comparison = status==='failed-base' ? (finalPassed ? 'base-failed-final-passed' : 'base-failed') :
    status==='failed' ? 'regression' : status==='passed' ? 'passed' : 'unknown'
  return {
    status, comparison, rollout:simulate(rows,n,passed), finalPassed, count: masks.length, passed: masks.length-fail.length-unknown.length,
    failed: fail, unknown, minimal, pending, largest,
    ...(skipped.length && {skipped}),
    ...(r.contract?.type==='events' && {deviations}),
    ...(metrics && {metrics}),
    allPairsPass: masks.filter(m=>size(m)===2).every(pass),
    allSinglePass: masks.filter(m=>size(m)===1).every(pass)
  }
}
