import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {z} from 'zod';

const schema=z.discriminatedUnion('type',[
  z.object({type:z.literal('ready')}),
  z.object({type:z.literal('wake'),word:z.literal('Explorer')}),
  z.object({type:z.literal('transcript'),text:z.string().min(1).max(4000)})
]);

export function startVoice(onWake:()=>Promise<boolean>,onTranscript:(text:string)=>void,onReady:(ready:boolean)=>void) {
  const child=spawn(process.env.XPLORER_VOICE_PYTHON??'python3',['software/voice/listen.py'],{stdio:['pipe','pipe','inherit']});
  child.stdin.on('error',()=>onReady(false));
  const lines=createInterface({input:child.stdout});
  lines.on('line',async line=>{
    try {
      const result=schema.parse(JSON.parse(line));
      if(result.type==='ready') onReady(true);
      if(result.type==='wake') child.stdin.write(await onWake()?'capture\n':'skip\n');
      if(result.type==='transcript') onTranscript(result.text);
    } catch {child.kill();}
  });
  child.on('error',()=>onReady(false));
  child.on('close',()=>onReady(false));
  return async()=>{
    lines.close();
    if(child.exitCode!==null||child.signalCode!==null||!child.pid) return;
    const closed=once(child,'close');
    child.kill();
    await closed;
  };
}
