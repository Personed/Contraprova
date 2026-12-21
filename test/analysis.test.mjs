import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {analyze} from '../lib/matrix.mjs'
import {compact,evaluate} from '../lib/agent.mjs'
const demos=JSON.parse(readFileSync(new URL('../web/demo.json',import.meta.url)))
test('D oculta a falha no resultado final, mas 30 ordens passam pelo erro',()=>{
  const r=evaluate(compact(demos[2]))
  assert.deepEqual(r.failed,['A+B+C','A+B+C+E'])
  assert.equal(r.finalPassed,true)
  assert.equal(r.minimal.length,1)
  assert.equal(r.minimal[0].properSubsets.length,7)
  assert.ok(r.minimal[0].properSubsets.every(row=>row.observed===1200))
  assert.equal(r.rollout.failed,30)
  assert.equal(r.rollout.passed,90)
  assert.equal(r.rollout.firstGood,'A → B → D → C → E')
})
test('O mesmo teste passa nas duas variantes da correção',()=>{
  for(const i of [1,3]){
    const s=analyze(demos[i])
    assert.equal(s.rollout.passed,120)
    assert.equal(s.passed,32)
    assert.deepEqual(s.largest,[31])
  }
})
test('Sem a consolidação, a versão final também falha',()=>{
  const s=analyze(demos[0])
  assert.deepEqual(s.failed,[7,15,23,31])
  assert.deepEqual(s.minimal,[7])
  assert.equal(s.rollout.failed,120)
})
test('Base já inválida e valores ausentes não incriminam branches',()=>{
  assert.equal(evaluate({expected:0,values:[1,0,0,1]}).status,'failed-base')
  assert.equal(evaluate({expected:0,values:[null,0,0,1]}).status,'unknown-base')
  const s=evaluate({expected:0,values:[0,0,null,1]})
  assert.equal(s.minimal.length,0)
  assert.deepEqual(s.unknown,['B'])
  const t=evaluate({expected:0,values:[0,0,null,0]})
  assert.equal(t.rollout.unknown,1)
  assert.equal(t.rollout.passed,1)
  assert.equal(t.status,'incomplete')
})
test('Dois mínimos independentes, ordem das linhas e dados inválidos',()=>{
  const m={expected:0,values:[0,0,0,1,0,0,1,0]}
  assert.deepEqual(evaluate(m).minimal.map(x=>x.group),['A+B','B+C'])
  assert.throws(()=>evaluate({...m,values:[1,2,3]}))
  assert.throws(()=>evaluate({...m,values:[0,0,0,1.3]}))
  const r=structuredClone(demos[2])
  r.rows.reverse()
  assert.deepEqual(evaluate(compact(r)),evaluate(compact(demos[2])))
  r.rows[1].mask=r.rows[0].mask
  assert.throws(()=>analyze(r))
})

test('#5 · distinguir alvo, vizinho e interação com base válida e inconclusivos', async()=>{
  const {judgeCheck}=await import('../platform/check-results.mjs')
  const checks={pr:23,heads:[{pr:11},{pr:23}],policy:{checkScope:'individual'}}
  const judge=(values,policy=checks.policy)=>{
    const summary=analyze({format:'counter/1',rule:'Teste',expected:1,branches:['X','Y'],unit:'pontos',
      rows:values.map((value,mask)=>value===null?{mask,value,error:'merge'}:{mask,value})})
    return judgeCheck(summary,{...checks,policy})
  }
  assert.equal(judge([2,1,1,1]).blocked,true)
  assert.equal(judge([null,1,1,1]).individual,'unknown-base')
  assert.equal(judge([1,1,null,1]).blocked,true)
  assert.equal(judge([1,1,2,1]).blocked,true)
  assert.equal(judge([1,null,1,1]).blocked,false)
  assert.equal(judge([1,null,1,1],{}).blocked,true)
  assert.deepEqual(judge([1,2,1,1]).others,[1])
  assert.deepEqual(judge([1,1,1,2]).involving,[3])
})
