import type {Recovery} from './recovery.ts';
import type {FastifyInstance} from 'fastify';
import {mkdirSync} from 'node:fs';
import {dirname,resolve,delimiter} from 'node:path';
import {randomBytes} from 'node:crypto';
import {z} from 'zod';
import type {createRobotTools} from '../agent/chat.ts';

const input=z.discriminatedUnion('type',[
  z.object({type:z.literal('input'),data:z.string().max(4096)}),
  z.object({type:z.literal('resize'),cols:z.number().int().min(2).max(500),rows:z.number().int().min(2).max(250)})
]);

export async function registerPiTerminal(app:FastifyInstance,directory:string,tools:ReturnType<typeof createRobotTools>,closeEnough:(left:string,right:string)=>boolean,recovery:Recovery,getRobotName:()=>string) {
  const {spawn}=await import('node-pty');
  const agentDir=resolve(directory,'chat','agent');
  mkdirSync(agentDir,{recursive:true,mode:0o700});
  const project=process.cwd();
  const bridgeKey=randomBytes(32).toString('hex');
  const loopback=['127.0.0.1','::1'];
  let busy=false;

  app.register(async bridge=>{
    bridge.addHook('onRequest',async(req,reply)=>{
      if(!loopback.includes(req.raw.socket.remoteAddress?.replace(/^::ffff:/,'')??'')||
        !closeEnough(req.headers.authorization??'','Bearer '+bridgeKey)) return reply.code(403).send();
    });
    bridge.get('/tools/identity',()=>({name:getRobotName()}));
    bridge.get('/tools/recovery',()=>busy?recovery.poll()??{}:{});
    bridge.post('/tools/recovery',req=>{
      const {id,choice}=z.object({id:z.string().uuid(),choice:z.enum(['retry','left','right','stop'])}).parse(req.body);
      return {accepted:busy&&recovery.decide(id,choice)};
    });
    bridge.post('/tools/recovery/trace',req=>{
      const {id,entry}=z.object({id:z.uuid(),entry:z.object({
        kind:z.enum(['assistant','tool-call','tool-result']),text:z.string().max(4000),tool:z.string().max(120).optional()
      })}).parse(req.body);
      if(busy&&recovery.transcript?.source==='terminal')recovery.record(id,entry);
      return {ok:true};
    });
    bridge.get('/tools',()=>tools.map(({name,label,description,parameters})=>({name,label,description,parameters})));
    bridge.post('/tools/:name',async(req,reply)=>{
      const {name}=z.object({name:z.string()}).parse(req.params);
      const tool=tools.find(candidate=>candidate.name===name);
      if(!tool) return reply.code(404).send({error:'Unknown robot tool'});
      const abort=new AbortController();
      const disconnect=()=>abort.abort();
      reply.raw.once('close',disconnect);
      try { return await tool.execute(name,req.body,abort.signal); }
      finally { reply.raw.off('close',disconnect); }
    });
  },{prefix:'/internal/pi'});

  app.get('/api/pi-terminal',{
    websocket:true,
    preValidation:async(req,reply)=>{
      const host=req.headers.host??'';
      const origin=req.headers.origin??'';
      if(!host||
        (origin!=='http://'+host&&origin!=='https://'+host)) {
        return reply.code(403).send({error:'Terminal requires a matching browser origin'});
      }
    }
  },socket=>{
    if(busy) { socket.close(1013,'Pi is open in another tab'); return; }
    let terminal:ReturnType<typeof spawn>;
    try {
      terminal=spawn(process.execPath,[resolve(project,'node_modules/.bin/pi'),'--no-extensions',
        '--extension',resolve(project,'software/agent/terminal-extension.ts')],{
        cwd:project,name:'xterm-256color',cols:80,rows:24,
        env:{
          HOME:process.env.HOME,USER:process.env.USER,LANG:process.env.LANG,
          PATH:dirname(process.execPath)+delimiter+(process.env.PATH??''),
          TERM:'xterm-256color',PI_CODING_AGENT_DIR:agentDir,
          XPLORER_PI_BRIDGE_KEY:bridgeKey,XPLORER_PI_BRIDGE_PORT:String((app.server.address() as {port:number}).port)
        }
      });
    } catch { socket.close(1011,'Pi could not start'); return; }
    busy=true;
    terminal.onData(data=>{
      if(socket.readyState!==1) return;
      if(socket.bufferedAmount>1_000_000) socket.close(1013,'Terminal connection too slow');
      else socket.send(data);
    });
    let exited=false;
    terminal.onExit(()=>{exited=true;busy=false;recovery.disconnect();socket.close();});
    socket.on('close',()=>{if(!exited){recovery.disconnect();terminal.kill();}});
    socket.on('error',()=>socket.close());
    socket.on('message',(data:Buffer)=>{
      try {
        const message=input.parse(JSON.parse(data.toString()));
        if(message.type==='resize') terminal.resize(message.cols,message.rows);
        else terminal.write(message.data);
      } catch {socket.close(1007,'Invalid terminal input');}
    });
  });
}
