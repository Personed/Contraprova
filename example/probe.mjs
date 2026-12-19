// Este arquivo fica fora das branches comparadas. A unidade é um token de saída.
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
const {charge}=await import(pathToFileURL(resolve('app.mjs')))
console.log(charge('geracao-1',1200))
