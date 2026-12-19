import test from 'node:test'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {makeServer} from '../server.js'
test('Site e MCP opcional, com dados numéricos',async t=>{
  const token='x'.repeat(35)
  const server=makeServer({token,origin:'https://example.invalid'})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const host='http://127.0.0.1:'+server.address().port
  const endpoint=host+'/mcp'
  const headers={authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'}
  const call=(method,params,extraHeaders={})=>fetch(endpoint,{method:'POST',headers:{...headers,...extraHeaders},body:JSON.stringify({jsonrpc:'2.0',id:2,method,params})})
  const rpc=async(...a)=>(await (await call(...a)).json()).result
  for(const path of ['/','/lib/matrix.mjs','/lib/agent.mjs','/app.mjs','/style.css','/demo.json','/healthz']){
    const response=await fetch(host+path)
    assert.equal(response.status,200)
    assert.ok((await response.text()).length)
  }
  assert.equal((await fetch(host+'/cli.mjs')).status,404)
  assert.equal((await fetch(endpoint)).status,401)
  assert.equal((await fetch(endpoint,{headers})).status,405)
  assert.equal((await call('tools/list',{}, {origin:'https://unauthorized.invalid'})).status,403)
  assert.equal((await call('test',{input:'0'.repeat(20000)})).status,413)
  assert.equal((await rpc('initialize',{protocolVersion:'2025-06-18'})).protocolVersion,'2025-06-18')
  assert.equal((await rpc('tools/list')).tools.length,2)
  assert.equal((await rpc('prompts/list')).prompts.length,1)
  const sample=await rpc('tools/call',{name:'exemplo_cobranca'})
  assert.equal(sample.structuredContent.rollout.failed,30)
  const result=await rpc('tools/call',{name:'analisar_matriz',arguments:{expected:140,values:[140,140,140,150]}})
  assert.equal(result.structuredContent.minimal[0].group,'A+B')
  const bad=await rpc('tools/call',{name:'analisar_matriz',arguments:{expected:0,values:[],code:'a'}})
  assert.equal(bad.isError,true)
})
test('Sem segredo o MCP fica desativado',async t=>{
  const st=makeServer({token:''})
  st.listen(0,'127.0.0.1')
  await once(st,'listening')
  t.after(()=>st.close())
  assert.equal((await fetch('http://127.0.0.1:'+st.address().port+'/mcp')).status,404)
})
