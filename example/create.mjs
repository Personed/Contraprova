import {resolve} from 'node:path'
import {createRepo} from './build.mjs'
const dest=resolve(process.argv[2]||'demo-git')
createRepo(dest)
console.log('Repositório de exemplo criado em',dest)
