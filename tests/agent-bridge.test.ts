import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import configure from '../software/agent/terminal-extension.ts';
import {Recovery} from '../software/server/recovery.ts';

test('terminal extension receives the incident, reports its transcript and responds over loopback', {timeout:8000},async t=>{
  const broker=new Recovery(),key='simulation-only';
  const toolResult=Promise.withResolvers<void>();
  const server=createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+key){res.writeHead(403).end();return;}
    if(req.url==='/internal/pi/tools'){res.end('[]');return;}
    if(req.url!=='/internal/pi/tools/recovery'&&req.url!=='/internal/pi/tools/recovery/trace'){res.writeHead(404).end();return;}
    if(req.method==='GET'){res.end(JSON.stringify(broker.poll()??{}));return;}
    let body='';for await(const chunk of req)body+=chunk;
    const {id,choice,entry}=JSON.parse(body);
    if(entry){
      broker.record(id,entry);res.end('{}');
      if(entry.kind==='tool-result')toolResult.resolve();
    }else res.end(JSON.stringify({accepted:broker.decide(id,choice)}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const env={...process.env};process.env.XPLORER_PI_BRIDGE_KEY=key;process.env.XPLORER_PI_BRIDGE_PORT=String(address.port);
  const handlers:Record<string,(event?:unknown)=>void>={};
  t.after(()=>{handlers.session_shutdown?.();broker.disconnect();server.close();server.closeAllConnections();process.env=env;});
  const event=Promise.withResolvers<{content:string;details:{id:string}}>();
  let respond!:(name:string,args:unknown)=>Promise<{details:{accepted:boolean}}>;
  await configure({on:(name:string,fn:(event?:unknown)=>void)=>{handlers[name]=fn;},setActiveTools:()=>{},
    registerTool:(tool:{name:string;execute:typeof respond})=>{if(tool.name==='navigation_recovery')respond=tool.execute;},
    sendMessage:event.resolve
  } as unknown as ExtensionAPI);
  handlers.session_start();broker.poll();
  const pose={x:1,y:2,heading:0};
  const incident={error:'Testblockade',pose,goal:{...pose,x:2},revision:'sim'};
  const transcript=broker.startTranscript(incident,'terminal');
  const reply=broker.ask(incident,new AbortController().signal,transcript.id);
  const message=await event.promise;assert.match(message.content,/Testblockade/);
  assert.equal(message.content,transcript.prompt);
  handlers.message_start({message:{role:'custom',customType:'navigation-incident',details:message.details}});
  handlers.message_end({type:'message_end',message:{role:'assistant',content:[{type:'text',text:'Ich prüfe den LiDAR-Scan.'}]}});
  handlers.tool_execution_start({type:'tool_execution_start',toolName:'get_lidar_scan',args:{}});
  handlers.tool_execution_end({type:'tool_execution_end',toolName:'get_lidar_scan',result:{content:[{type:'text',text:'Scan verfügbar'}]}});
  await toolResult.promise;
  assert.deepEqual(transcript.entries,[
    {kind:'assistant',text:'Ich prüfe den LiDAR-Scan.'},
    {kind:'tool-call',tool:'get_lidar_scan',text:'{}'},
    {kind:'tool-result',tool:'get_lidar_scan',text:'Scan verfügbar'}
  ]);
  const result=await respond('test',{id:message.details.id,choice:'retry'});
  assert.equal(result.details.accepted,true);assert.equal(await reply,'retry');
});
