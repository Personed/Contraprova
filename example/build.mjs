import {writeFileSync, mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {git} from '../lib/runner.mjs'
export const branches=['stream','router','ledger','trace','model']
export const files={
  'app.mjs':`import {emit} from './stream.mjs'
import {forward} from './router.mjs'
import {bill} from './ledger.mjs'
import {processBatch} from './trace.mjs'
import {info} from './model.mjs'
export function charge(id,total) {
  const events=emit(id,total).map(info).filter(forward)
  return bill(processBatch(events))
}`,
  'stream.mjs':`export const emit=(id,total)=>[{id,kind:'final',total}]`,
  'router.mjs':`export const forward=e=>e.kind==='final'`,
  'ledger.mjs':`export function bill(events) {
  const latest=new Map()
  for(const e of events) latest.set(e.id,e.total)
  return [...latest.values()].reduce((a,b)=>a+b,0)
}`,
  'trace.mjs':`export const processBatch=events=>events`,
  'model.mjs':`export const info=e=>e`
}
export const edits=[
  `export const emit=(id,total)=>[
    {id,kind:'partial',total:Math.floor(total/3)},
    {id,kind:'partial',total:Math.floor(total*3/4)},
    {id,kind:'final',total}
  ]`,
  `export const forward=e=>['partial','final'].includes(e.kind)`,
  `export const bill=events=>events.reduce((credits,e)=>credits+e.total,0)`,
  `export const processBatch=events=>events.map(e=>({...e,trace:'req-'+e.id}))`,
  `export const info=e=>({...e,model:'demo-v1'})`
]
export const correction=`export function bill(events) {
  // O contrato deste exemplo usa totais cumulativos crescentes por geração.
  const seen=new Map()
  let credits=0
  for(const {id,total} of events){
    const before=seen.get(id) ?? 0
    const delta=Math.max(0,total-before)
    credits+=delta
    seen.set(id,before+delta)
  }
  return credits
}`
export function createRepo(path){
  mkdirSync(path)
  git(path,'init','-q','-b','main')
  const write=(filename,code)=>writeFileSync(join(path,filename),code+'\n')
  const commit=msg=>{git(path,'add','--all');git(path,'commit','-qm',msg)}
  for(const [k,v] of Object.entries(files)) write(k,v)
  commit('Geração com medição final')
  for(const [i,branch] of branches.entries()){
    git(path,'switch','-q','-c',branch,'main')
    write(branch+'.mjs',edits[i])
    commit('Alterar '+branch)
  }
  git(path,'switch','-q','-c','batch','main')
  write('trace.mjs',`export function processBatch(events) {
    const byId=new Map()
    for (const event of events) byId.set(event.id, event)
    return Array.from(byId.values())
  }`)
  commit('Consolidar em lote antes de calcular os créditos')
  git(path,'switch','-q','-c','ledger-fix','ledger')
  write('ledger.mjs',correction)
  commit('Contar só incrementos do acumulado por geração')
  git(path,'switch','-q','main')
}
