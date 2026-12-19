import {execFileSync} from 'node:child_process'
import {realpathSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {FORMAT, sortedMasks, indices, validate} from './matrix.mjs'

// Exclusivo da CLI local. O processo web nunca importa este módulo.
const env = {...process.env, GIT_TERMINAL_PROMPT:'0', GIT_MERGE_AUTOEDIT:'no'}
for (const k of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[k]
const command = (cmd,args,cwd,timeout=30000) => execFileSync(cmd,args,{
  cwd,env,timeout,maxBuffer:256*1024,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true
}).trim()
export function git(cwd,...args) {
  return command('git',['-c','user.name=Contraprova','-c','user.email=local@example.invalid',
    '-c','commit.gpgSign=false','-c','rerere.enabled=false','-c','merge.autoStash=false','-C',cwd,...args],cwd)
}
export function scan({repo, base, branches, probe, measure, expected, rule, unit, repeat=1, timeout=15000, onError=()=>{}}){
  const src=realpathSync(repo), script=measure?null:realpathSync(probe)
  if(!Array.isArray(branches)||branches.length<1||branches.length>5) throw Error('Use de uma a cinco branches.')
  if(!Number.isInteger(repeat)||repeat<1||repeat>5) throw Error('Repetições válidas de 1 a 5.')
  if(!Number.isInteger(timeout)||timeout<100||timeout>300000) throw Error('Limite por medição de 100 a 300000 ms.')
  const refs=[base,...branches].map(ref=>git(src,'rev-parse','--verify','--end-of-options',ref+'^{commit}'))
  const result={format:FORMAT,rule,unit,expected,branches,commits:refs,repeat,rows:[]}
  const masks=sortedMasks(branches.length)
  validate({...result,rows:masks.map(mask=>({mask,value:expected}))})
  const scratch=mkdtempSync(join(tmpdir(),'contraprova-'))
  try {
    git(scratch,'init','-q')
    git(scratch,'fetch','-q','--no-tags','--no-recurse-submodules','--',src,...new Set(refs))
    for(const mask of masks) {
      const cwd=join(scratch,'run-'+mask)
      let stage='merge'
      try {
        git(scratch,'worktree','add','-q','--detach',cwd,refs[0])
        for(const i of indices(mask)) git(cwd,'merge','--no-edit','--no-ff','-q',refs[i+1])
        stage='probe'
        const values=Array.from({length:repeat},()=>{
          const output=measure?measure(cwd):command(process.execPath,[script],cwd,timeout)
          if(!/^-?[0-9]+$/.test(output)||!Number.isSafeInteger(Number(output))) throw Error('O teste precisa imprimir só um inteiro.')
          return Number(output)
        })
        result.rows.push(values.every(v=>v===values[0])?{mask,value:values[0]}:{mask,value:null,error:'unstable'})
      } catch(error) {
        onError(mask, stage, String(error.stderr || error.message).slice(-500))
        result.rows.push({mask,value:null,error:stage})
      } finally {
        rmSync(cwd,{recursive:true,force:true})
      }
    }
  } finally { rmSync(scratch,{recursive:true,force:true}) }
  return validate(result)
}
