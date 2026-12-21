import {readFileSync,writeFileSync} from 'node:fs'
const load=path=>readFileSync(new URL(path,import.meta.url),'utf8')
const html=load('web/index.html')
// O HTML avulso usa as fontes do sistema e não requisita ativos do servidor.
const theme=load('client/theme.css').replace(/@font-face\s*\{[^}]*\}/g,'')
const css=theme+'\n'+load('web/style.css')
const data=load('web/demo.json')
const js=[load('lib/profiles.mjs'),load('lib/events.mjs'),load('lib/measurement.mjs'),load('lib/sequences.mjs'),load('lib/matrix.mjs'),load('lib/agent.mjs').split('export function compact')[0],load('web/app.mjs')].join('\n')
  .replace(/^import .*$/gm,'').replace(/^export /gm,'').replace("await fetch('/demo.json').then(response=>response.json())",()=>data)
const bundled=html.replace('<link rel="stylesheet" href="/theme.css">','').replace('<link rel="stylesheet" href="/style.css">',()=>'<style>'+css+'</style>')
  .replace('<script type="module" src="/app.mjs"></script>',()=>'<script>\n(()=>{\n"use strict"\n'+js.replaceAll('</script','<\\/script')+'\n})()\n</script>')
writeFileSync(process.argv[2]||'Counter.html',bundled)
