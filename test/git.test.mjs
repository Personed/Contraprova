import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {createRepo} from '../example/build.mjs'
import {git,scan} from '../lib/runner.mjs'
import {analyze} from '../lib/matrix.mjs'
test('CLI testa branches reais sem alterar a árvore original',t=>{
  const dir=mkdtempSync(join(tmpdir(),'cp-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const repo=join(dir,'repo')
  createRepo(repo)
  const probe=fileURLToPath(new URL('../example/probe.mjs',import.meta.url))
  const cli=fileURLToPath(new URL('../cli.mjs',import.meta.url))
  const out=join(dir,'out.json')
  const branch=git(repo,'branch','--show-current')
  const refs=git(repo,'show-ref')
  writeFileSync(join(repo,'local.txt'),'rascunho')
  const flags=['--repo',repo,'--probe',probe,'--unit','tokens','--expected','1200','--repeat','2']
  const r=spawnSync(process.execPath,[cli,...flags,'--out',out,'stream','router','ledger'],{encoding:'utf8'})
  assert.equal(r.status,1,r.stderr)
  assert.equal(JSON.parse(readFileSync(out)).format,'counter/1')
  assert.deepEqual(analyze(JSON.parse(readFileSync(out))).minimal,[7])
  const after=spawnSync(process.execPath,[cli,...flags,'stream','router','ledger-fix'],{encoding:'utf8'})
  assert.equal(after.status,0,after.stderr)
  assert.equal(analyze(JSON.parse(after.stdout)).passed,8)
  const conflict=scan({base:'main',branches:['trace','batch'],probe,expected:1200,repo,rule:'Teste',unit:'tokens'})
  assert.deepEqual(analyze(conflict).unknown,[3])
  assert.equal(conflict.rows.at(-1).error,'merge')
  assert.equal(git(repo,'show-ref'),refs)
  assert.equal(git(repo,'branch','--show-current'),branch)
  assert.equal(git(repo,'status','--porcelain'),'?? local.txt')
})
