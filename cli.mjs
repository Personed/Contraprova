import {writeFileSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {analyze,code,orderAnalysis} from './lib/matrix.mjs'
import {scan} from './lib/runner.mjs'
if (process.argv[2] === 'inspect') {
  const { inspect } = await import('./scripts/inspect.mjs')
  await inspect(process.argv.slice(3))
} else try {
  const {values:v,positionals:branches}=parseArgs({allowPositionals:true,options:{
    repo:{type:'string',default:'.'}, base:{type:'string',default:'main'}, probe:{type:'string'},
    expected:{type:'string'},rule:{type:'string',default:'Valor observado'},unit:{type:'string',default:'unidades'},
    out:{type:'string'},repeat:{type:'string',default:'1'},timeout:{type:'string',default:'15000'},
    order:{type:'string',multiple:true},rollback:{type:'string',multiple:true},
    irreversible:{type:'string'},help:{type:'boolean'}
  }})
  if(v.help||!v.probe||!v.expected||branches.length<1||branches.length>5){
    console.log('node cli.mjs --repo ./repo --base main --probe ./regra.mjs --expected 1200 --unit tokens --rule "Total por geração" --out relatorio.json branch-a [branch-b branch-c ...]\nUse só com código e teste confiáveis. Executa Node no computador local. --repeat 1 a 5. --timeout em ms.')
    console.log('Opcional · --order auto escolhe ordens pela simulação. Repita --order ABC --order CAB para executar sequências explícitas. As letras seguem a ordem dos argumentos.')
    console.log('Use --rollback B --rollback CB para ensaiar retiradas independentes após cada entrega. Sem --order, a escolha é automática. --irreversible A impede retirar A.')
    console.log('node cli.mjs inspect <referência> [--json] ou node cli.mjs inspect --offline arquivo.json [--json]')
    console.log('Comparar com uma entrega anterior · acrescente --against <referência> ou --against anterior.json em modo offline.')
    process.exitCode=v.help?0:2
  } else {
    const report=scan({...v,orders:v.order,rollbacks:v.rollback,expected:Number(v.expected),repeat:Number(v.repeat),timeout:Number(v.timeout),branches,
      onError:(m,step,msg)=>console.error(code(m),step,msg)})
    const data=JSON.stringify(report,null,2)+'\n'
    if(v.out) writeFileSync(v.out,data,{flag:'wx'})
    else process.stdout.write(data)
    const s=analyze(report)
    console.error(s.status, s.passed+'/'+s.count, ...(s.status==='failed-base'?[s.finalPassed?'base divergente, final passou':'base já divergente']:[]), 'Mínimos comprovados',s.minimal.map(code).join(', ')||'nenhum')
    process.exitCode= s.status==='passed'?0:s.unknown.length||s.status!=='failed'?2:1
    if(report.sequences){
      console.error('Simulação ·',s.rollout.failed+'/'+s.rollout.total,'ordens com divergência')
      const {executed,plans}=orderAnalysis(report)
      for(const seq of executed){
        console.error('Git ·',seq.order,seq.status,seq.elapsedMs+' ms',seq.steps[0].evidence.split('/steps')[0])
        for(const step of seq.steps){
          if(step.status!=='passed'||step.maskedBy||step.dependency||step.different)
            console.error(' ',code(step.mask),step.reason||step.status,step.maskedBy?'mascarada por '+step.maskedBy:'',step.dependency?'sensível à ordem':step.different?'difere da simulação':'',step.evidence)
        }
        if(seq.unknown || seq.steps[0].status!=='passed') process.exitCode=2
        else if(seq.failed && !process.exitCode) process.exitCode=1
      }
      for(const plan of plans){
        console.error('Plano ·',plan.order,'→ retirar',plan.rollback,'·',plan.status,'·',plan.elapsedMs+' ms')
        for(const step of plan.steps)
          console.error('  −'+step.letter,code(step.mask),step.reason||step.status,
            typeof step.value==='number'?step.value+' '+report.unit:'',
            step.reopened?'falha após retirada':'',step.different?'difere da matriz':'',step.evidence)
        if(plan.status!=='passed'){
          const best=plan.recommendation
          console.error(best?'Alternativa medida · '+best.order+' → retirar '+best.rollback:
            'Sem plano aprovado para esta retirada. Ensaie uma correção direta.')
        }
        if(plan.unknown) process.exitCode=2
        else if(plan.failed && !process.exitCode) process.exitCode=1
      }
    }
  }
} catch(e){ console.error(e.message); process.exitCode=2 }
