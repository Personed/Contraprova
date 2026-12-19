import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {timingSafeEqual} from 'node:crypto'
import {dispatch,versions} from './lib/agent.mjs'
const load=path=>readFileSync(new URL(path,import.meta.url))
const examples=JSON.parse(load('./web/demo.json'))
const pages=new Map([
  ['/', ['text/html',load('./web/index.html')]],
  ['/app.mjs',['text/javascript',load('./web/app.mjs')]],
  ['/lib/matrix.mjs',['text/javascript',load('./lib/matrix.mjs')]],
  ['/lib/agent.mjs',['text/javascript',load('./lib/agent.mjs')]],
  ['/style.css',['text/css',load('./web/style.css')]],
  ['/demo.json',['application/json',load('./web/demo.json')]]
])
export function makeServer({token=process.env.MCP_TOKEN,origin=process.env.MCP_ORIGIN}={}){
  const active=Boolean(token && token.length>=32)
  return createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    const send=(status,obj='')=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}); res.end(obj===''?'':JSON.stringify(obj))}
    const path=req.url.split('?')[0]
    if(['GET','HEAD'].includes(req.method)){
      if(pages.has(path)){
        const [type,body]=pages.get(path)
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Content-Length':body.length})
        return res.end(req.method==='HEAD'?undefined:body)
      }
      if(path==='/healthz')return send(200,{ok:true,mcp:active})
    }
    if(!active||path!=='/mcp')return send(404,{error:'Indisponível'})
    if(req.headers.origin!==undefined&&(!origin||req.headers.origin!==origin))return send(403)
    const auth=Buffer.from(req.headers.authorization||''), want=Buffer.from('Bearer '+token)
    if(auth.length!==want.length||!timingSafeEqual(auth,want)){
      res.setHeader('WWW-Authenticate','Bearer')
      return send(401)
    }
    if(req.method!=='POST'){res.setHeader('Allow','POST');return send(405)}
    if(req.headers['mcp-protocol-version']&&!versions.includes(req.headers['mcp-protocol-version']))return send(400)
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return send(415)
    if(Number(req.headers['content-length'])>16384)return send(413)
    let msg
    try {
      const chunks=[];let bytes=0
      for await(const chunk of req){bytes+=chunk.length;if(bytes>16384)return send(413);chunks.push(chunk)}
      msg=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {return send(400,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'JSON inválido'}})}
    if(msg?.jsonrpc!=='2.0'||Array.isArray(msg))return send(400)
    if(typeof msg.method!=='string')return send(Object.hasOwn(msg,'result')||Object.hasOwn(msg,'error')?202:400)
    if(!Object.hasOwn(msg,'id'))return send(202)
    if(!['string','number'].includes(typeof msg.id))return send(400)
    return send(200,dispatch(msg,examples))
  })
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const port=Number(process.env.PORT||80)
  makeServer().listen(port,'0.0.0.0',()=>console.log('Contraprova na porta '+port))
}
