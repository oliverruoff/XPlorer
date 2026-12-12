import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import configure from '../software/agent/terminal-extension.ts';
import {Recovery} from '../software/server/recovery.ts';

test('terminal extension receives the incident and responds over loopback', {timeout:8000},async t=>{
  const broker=new Recovery(),key='simulation-only';
  const server=createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+key){res.writeHead(403).end();return;}
    if(req.url==='/internal/pi/tools'){res.end('[]');return;}
    if(req.url!=='/internal/pi/tools/recovery'){res.writeHead(404).end();return;}
    if(req.method==='GET'){res.end(JSON.stringify(broker.poll()??{}));return;}
    let body='';for await(const chunk of req)body+=chunk;
    const {id,choice}=JSON.parse(body);res.end(JSON.stringify({accepted:broker.decide(id,choice)}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const env={...process.env};process.env.XPLORER_PI_BRIDGE_KEY=key;process.env.XPLORER_PI_BRIDGE_PORT=String(address.port);
  const handlers:Record<string,()=>void>={};
  t.after(()=>{handlers.session_shutdown?.();broker.disconnect();server.close();server.closeAllConnections();process.env=env;});
  const event=Promise.withResolvers<{content:string;details:{id:string}}>();
  let respond!:(name:string,args:unknown)=>Promise<{details:{accepted:boolean}}>;
  await configure({on:(name:string,fn:()=>void)=>{handlers[name]=fn;},setActiveTools:()=>{},
    registerTool:(tool:{name:string;execute:typeof respond})=>{if(tool.name==='navigation_recovery')respond=tool.execute;},
    sendMessage:event.resolve
  } as unknown as ExtensionAPI);
  handlers.session_start();broker.poll();
  const pose={x:1,y:2,heading:0};
  const reply=broker.ask({error:'Testblockade',pose,goal:{...pose,x:2},revision:'sim'},new AbortController().signal);
  const message=await event.promise;assert.match(message.content,/Testblockade/);
  const result=await respond('test',{id:message.details.id,choice:'retry'});
  assert.equal(result.details.accepted,true);assert.equal(await reply,'retry');
});
