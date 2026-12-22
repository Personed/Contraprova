import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {branches, createRepo} from './example/build.mjs'
import {scan} from './lib/runner.mjs'
import {analyze,code,orderAnalysis} from './lib/matrix.mjs'
const temp=mkdtempSync(join(tmpdir(),'counter-demo-'))
try {
  const repo=join(temp,'repo')
  createRepo(repo)
  const pair=[]
  for(const batch of [false,true]) for(const fixed of [false,true]){
    const report=scan({repo,base:'main',branches:branches.map(b=>fixed&&b==='ledger'?'ledger-fix':batch&&b==='trace'?'batch':b),
      probe:fileURLToPath(new URL('./example/probe.mjs',import.meta.url)),
      expected:1200,rule:'Uma geração deve debitar apenas o total final',unit:'tokens',
      orders:batch?(fixed?['ABDCE','ABCDE']:['auto']):undefined,
      rollbacks:batch?['D','DC','CD']:undefined,
      onError:(m,stage,msg)=>console.error(code(m),stage,msg)})
    const s=analyze(report)
    console.log(batch?'Com lote':'Sem lote',fixed?'Com ajuste':'Original',JSON.stringify(s))
    assert.deepEqual(s.unknown,[])
    assert.deepEqual(s.minimal,fixed?[]:[7])
    assert.deepEqual(s.failed,fixed?[]:batch?[7,23]:[7,15,23,31])
    assert.equal(s.rollout.failed,fixed?0:batch?30:120)
    assert.equal(s.rollout.passed,fixed?120:batch?90:0)
    if(batch){
      const {executed,plans}=orderAnalysis(report)
      const unsafe=executed.find(x=>x.order==='ABCDE')
      assert.equal(executed.find(x=>x.order==='ABDCE').status,'passed')
      assert.equal(unsafe.status,fixed?'passed':'failed')
      assert.equal(unsafe.steps[3].value,fixed?1200:2500)
      assert.equal(unsafe.steps[4].maskedBy,fixed?undefined:'D')
      const options=plans.filter(p=>p.order==='ABDCE')
      assert.equal(options.length,3)
      assert.equal(options.find(p=>p.rollback==='CD').status,'passed')
      const removeD=options.find(p=>p.rollback==='D')
      assert.equal(removeD.steps[0].reopened,!fixed)
      assert.equal(removeD.steps[0].value,fixed?1200:2500)
      assert.deepEqual(options.find(p=>p.rollback==='DC').steps.map(s=>s.value),[fixed?1200:2500,1200])
      assert.equal(plans.filter(p=>p.status==='passed').length,fixed?6:1)
    }
    assert.equal(s.finalPassed,batch||fixed)
    assert.ok(s.allSinglePass&&s.allPairsPass)
    assert.ok(report.rows.every(row=>row.value===(!fixed&&(row.mask&7)===7&&(!batch||!(row.mask&8))?2500:1200)))
    pair.push(report)
  }
  writeFileSync(new URL('./web/demo.json',import.meta.url),JSON.stringify(pair,null,2)+'\n')
} finally {rmSync(temp,{recursive:true,force:true})}
