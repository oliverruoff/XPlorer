import {once} from 'node:events';
import {execFile,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {z} from 'zod';

const schema=z.discriminatedUnion('type',[
  z.object({type:z.literal('ready')}),
  z.object({type:z.literal('wake'),word:z.string().min(1).max(80)}),
  z.object({type:z.literal('transcript'),text:z.string().max(4000)})
]);

const python=()=>process.env.XPLORER_VOICE_PYTHON??'python3';
const listener='software/voice/listen.py';

export async function checkWakeWord(word:string) {
  let missing:string[];
  try {
    const {stdout}=await promisify(execFile)(python(),[listener,'--check-word',word.toLowerCase()],
      {timeout:15_000,maxBuffer:8192});
    missing=z.array(z.string()).parse(JSON.parse(stdout));
  } catch(error) {
    throw new Error('Could not check the wake word. Please try again.',{cause:error});
  }
  if(missing.length) throw new Error('The installed English voice model does not recognize: '+missing.join(', '));
}

export async function captureWakeWord(signal:AbortSignal,onReady:()=>void) {
  const abort=AbortSignal.any([signal,AbortSignal.timeout(20_000)]);
  abort.throwIfAborted();
  const child=spawn(python(),[listener,'--capture-wake-word'],{stdio:['ignore','pipe','inherit']});
  const stop=()=>child.kill();
  abort.addEventListener('abort',stop,{once:true});
  let transcript:string|undefined;
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{
    try {
      const event=schema.parse(JSON.parse(line));
      if(event.type==='ready') onReady();
      if(event.type==='transcript') transcript=event.text;
    } catch {stop();}
  });
  try {
    const [code]=await once(child,'close');
    abort.throwIfAborted();
    if(code!==0||transcript===undefined) throw new Error('Voice capture failed');
    return transcript;
  } catch(error) {
    throw new Error('Could not capture speech from the robot microphone. Try again.',{cause:error});
  } finally {
    lines.close();
    abort.removeEventListener('abort',stop);
  }
}

export function startVoice(wakeWords:string[],onWake:(word:string)=>Promise<boolean>,onTranscript:(text:string)=>void,onReady:(ready:boolean)=>void,onExit:()=>void=()=>{}) {
  const child=spawn(python(),[listener],{stdio:['pipe','pipe','inherit'],env:{...process.env,XPLORER_WAKE_WORDS:JSON.stringify(wakeWords)}});
  child.stdin.on('error',()=>onReady(false));
  const lines=createInterface({input:child.stdout});
  lines.on('line',async line=>{
    try {
      const result=schema.parse(JSON.parse(line));
      if(result.type==='ready') onReady(true);
      if(result.type==='wake') child.stdin.write(await onWake(result.word)?'capture\n':'skip\n');
      if(result.type==='transcript') onTranscript(result.text);
    } catch {child.kill();}
  });
  child.on('error',()=>onReady(false));
  child.on('close',()=>{onReady(false);onExit();});
  return async()=>{
    lines.close();
    if(child.exitCode!==null||child.signalCode!==null||!child.pid) return;
    const closed=once(child,'close');
    child.kill();
    await closed;
  };
}
