import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createRepo } from '../example/build.mjs'
import { git } from '../lib/runner.mjs'

const path = resolve('demo-git')
if (existsSync(path)) {
  console.error('demo-git já existe. O diretório foi preservado.')
  process.exitCode = 1
} else {
  createRepo(path)
  console.log('Base e mudanças do exemplo em demo-git')
  for (const ref of ['main', 'stream', 'router', 'ledger', 'batch', 'model', 'ledger-fix'])
    console.log(git(path, 'rev-parse', ref), ref)
}
