// Exercita os manipuladores e o texto com elementos mínimos, sem motor de layout.
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import * as matrix from '../lib/matrix.mjs'
import * as quality from '../lib/quality.mjs'
import {prompt} from '../lib/agent.mjs'
const load=file=>readFileSync(new URL('../web/'+file,import.meta.url),'utf8')
test('Painel compara as versões, muda grupos e abre relatórios locais',async()=>{
  class Element {
    attrs={};dataset={};children=[];className='';textContent='';hidden=false
    setAttribute(k,v){this.attrs[k]=String(v)}
    append(e){this.children.push(e)}
    replaceChildren(){this.children=[]}
    getBoundingClientRect(){return {width:630}}
    walk(){return [this,...this.children.flatMap(c=>c.walk())]}
  }
  const elements=new Map([...load('index.html').matchAll(/ id="([\w-]+)"/g)].map(m=>[m[1],new Element()]))
  const get=id=>elements.get(id)
  const byClass=cl=>[...elements.values()].flatMap(e=>e.walk()).filter(e=>e.className.split(' ').includes(cl.slice(1)))
  const doc={defaultView:{addEventListener(){}},getElementById:get,querySelector:selector=>get(selector.slice(1)),querySelectorAll:byClass,createElement:()=>new Element()}
  const context={...matrix,...quality,prompt,document:doc,window:{addEventListener(){}},examples:JSON.parse(load('demo.json'))}
  const js=load('app.mjs').replace(/^import .*$/gm,'').replace(/^export /gm,'').replace("await fetch('/demo.json').then(response=>response.json())",'examples')
  vm.runInNewContext(js,context,{timeout:1000})
  assert.equal(byClass('.cell').length,32)
  assert.equal(byClass('.phase').length,10)
  assert.equal(get('value').textContent,'2.500')
  assert.match(get('counts').textContent,/30 de 120/)
  get('all').onclick()
  assert.equal(get('value').textContent,'1.200')
  byClass('.phase')[2].onclick()
  assert.equal(get('value').textContent,'2.500')
  get('after').onclick()
  assert.equal(get('value').textContent,'1.200')
  get('before').onclick()
  get('alt').onclick()
  assert.match(get('counts').textContent,/120 de 120/)
  byClass('.choice')[0].onclick()
  assert.equal(get('value').textContent,'1.200')
  get('file').files=[{size:50,text:async()=>JSON.stringify({format:'counter/1',expected:1,rule:'Uma vez',unit:'vez',branches:['first','second'],rows:[1,1,1,2].map((value,mask)=>({mask,value}))})}]
  await get('file').onchange()
  assert.equal(get('title').textContent,'Uma vez')
  assert.equal(get('group').textContent,'A+B')
  assert.equal(get('value').textContent,'2')
  assert.equal(byClass('.cell').length,4)
  get('file').files=[{size:10,text:async()=>'{}'}]
  await get('file').onchange()
  assert.equal(get('notice').hidden,false)
  get('reset').onclick()
  assert.equal(get('value').textContent,'2.500')
})
