import {readFileSync} from 'node:fs'
import {compact} from './lib/agent.mjs'
try { console.log(JSON.stringify(compact(JSON.parse(readFileSync(process.argv[2],'utf8'))))) }
catch (e) { console.error('Use node resumo.mjs relatorio.json',e.message); process.exitCode=2 }
