import {spawn, type ChildProcessByStdio} from 'node:child_process';
import type {Readable, Writable} from 'node:stream';
import type {FastifyInstance} from 'fastify';
import type {Media} from './media.ts';

type Direction = 'listen' | 'talk';
type AudioProcess = ChildProcessByStdio<Writable, Readable, null>;
const pcm = ['-q','-t','raw','-f','S16_LE','-r','16000','-c','1','--period-time=20000','--buffer-time=60000'];

function stopAudio(child:AudioProcess) {
  // aplay can stay blocked on input after SIGTERM; live audio should stop without draining.
  child.kill('SIGKILL');
  child.stdin.destroy();
}

export function registerLiveAudio(app:FastifyInstance, media:Media, available:()=>boolean) {
  app.get('/api/live-audio',{websocket:true,preHandler:async(req,reply)=>{
    const {host,origin}=req.headers;
    if(!origin||(origin!==`http://${host}`&&origin!==`https://${host}`))
      return reply.code(403).send({error:'Ungültiger Ursprung'});
    if(!available()) return reply.code(503).send({error:'Roboter-Audio nicht verfügbar'});
  }},socket=>{
    const wanted=new Set<Direction>();
    const processes=new Map<Direction,AudioProcess>();
    const session=new AbortController();
    const stop=()=>session.abort();
    const fail=(message:string)=>{
      if(socket.readyState===socket.OPEN) socket.send(message);
      stop();
    };
    let update=(_direction:Direction)=>{};
    socket.on('message',(data:Buffer|ArrayBuffer|Buffer[],binary:boolean)=>{
      if(session.signal.aborted) return;
      if(binary) {
        const input=processes.get('talk')?.stdin;
        if(wanted.has('talk')&&Buffer.isBuffer(data)&&data.length===640&&input?.writable&&input.writableLength<1920)
          input.write(data);
        return;
      }
      const command=data.toString();
      const direction=command.endsWith('listen')?'listen':'talk';
      if(command===`+${direction}`) wanted.add(direction);
      else if(command===`-${direction}`) wanted.delete(direction);
      else return;
      update(direction);
    });
    socket.on('close',stop);
    socket.on('error',stop);
    let alive=true;
    socket.on('pong',()=>{alive=true;});
    const heartbeat=setInterval(()=>{
      if(socket.readyState!==socket.OPEN){stop();return;}
      if(!alive) {socket.terminate();stop();return;}
      alive=false;
      socket.ping();
    },5000);
    session.signal.addEventListener('abort',()=>{
      clearInterval(heartbeat);
      socket.close();
    },{once:true});

    void media.liveAudio(session.signal,async (signal,claimSpeaker,releaseSpeaker)=>{
      const exited=new Map<Direction,Promise<void>>();
      update=direction=>{
        const current=processes.get(direction);
        if(!wanted.has(direction)) {
          if(current&&!current.killed)stopAudio(current);
          return;
        }
        if(current||signal.aborted) return;
        const capture=direction==='listen';
        if(!capture&&!claimSpeaker()){
          wanted.delete('talk');
          socket.send('Roboter spricht gerade. Bitte kurz warten.');
          return;
        }
        const device=capture?process.env.XPLORER_MIC:process.env.XPLORER_SPEAKER;
        const child=spawn(capture?'arecord':'aplay',['-D',device??'default',...pcm],
          {stdio:['pipe','pipe','ignore']});
        processes.set(direction,child);
        child.stdin.on('error',()=>{});
        child.on('error',()=>{}); // The close event also follows a failed spawn.
        child.stdout.on('data',(chunk:Buffer)=>{
          if(capture&&wanted.has(direction)&&!child.killed&&!signal.aborted&&
            socket.readyState===socket.OPEN&&socket.bufferedAmount<3200) socket.send(chunk);
        });
        exited.set(direction,new Promise(resolve=>child.once('close',()=>{
          if(!capture)releaseSpeaker();
          processes.delete(direction);
          exited.delete(direction);
          resolve();
          if(signal.aborted) return;
          if(child.killed) update(direction);
          else fail(capture?'Robotermikrofon konnte nicht streamen.':'Roboterlautsprecher konnte nicht abspielen.');
        })));
      };
      for(const direction of wanted) update(direction);
      await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
      for(const child of processes.values()) if(!child.killed)stopAudio(child);
      await Promise.all(exited.values());
      stop();
    }).catch(error=>fail(error instanceof Error?error.message:'Live-Audio fehlgeschlagen.'));
  });
}
