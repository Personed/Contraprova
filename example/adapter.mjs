// Adaptador confiável do exemplo. A entrada só contém dados de teste.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
const input=JSON.parse(readFileSync(0,'utf8'))
if(!Number.isSafeInteger(input.total)||input.total<0)throw Error('Informe total inteiro.')
const {charge}=await import(pathToFileURL(resolve('app.mjs')))
console.log(charge('geracao-1',input.total))
