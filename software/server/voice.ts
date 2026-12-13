import {once} from 'node:events';
import {execFile,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {z} from 'zod';
import {wav} from './sounds.ts';

const transcriptSchema=z.object({
  type:z.literal('transcript'),text:z.string().max(4000),pcm:z.string().max(341_336).optional()
});
type Transcript=z.infer<typeof transcriptSchema>;

const schema=z.discriminatedUnion('type',[
  z.object({type:z.literal('ready')}),
  z.object({type:z.literal('wake'),word:z.string().min(1).max(80)}),
  transcriptSchema
]);

const python=()=>process.env.XPLORER_VOICE_PYTHON??'python3';
const listener='software/voice/listen.py';
export const voiceLanguageSchema=z.enum(['en','de']);
export type VoiceLanguage=z.infer<typeof voiceLanguageSchema>;
export const voiceLanguages=voiceLanguageSchema.options;
export const defaultWakeWords={en:'Explorer',de:'hallo roboter'};
export const voiceModel=(language:VoiceLanguage)=>language==='de'?process.env.XPLORER_VOSK_MODEL_DE:process.env.XPLORER_VOSK_MODEL;
export const voiceEnvironment=(language:VoiceLanguage)=>({...process.env,XPLORER_VOSK_MODEL:voiceModel(language)});
export const transcriptionKey=()=>process.env.XPLORER_TRANSCRIPTION_API_KEY?.trim()||process.env.OPENAI_API_KEY?.trim();
export const transcriptionModes=z.enum(['local','openai']);
export type TranscriptionMode=z.infer<typeof transcriptionModes>;

export const transcriptionModels=z.enum(['gpt-transcribe','whisper-1','gpt-4o-transcribe','gpt-4o-mini-transcribe']);
export type TranscriptionModel=z.infer<typeof transcriptionModels>;
export const transcriptionLanguages=z.enum(['match','auto','de','en']);
export type TranscriptionLanguage=z.infer<typeof transcriptionLanguages>;
export const defaultTranscriptionModel:TranscriptionModel='gpt-transcribe';

export async function transcribeCommand({text,pcm}:Transcript,language:VoiceLanguage|undefined,signal:AbortSignal,
  {key,model,onError}:{key?:string;model:TranscriptionModel;onError?:(reason:string)=>void}={key:transcriptionKey(),model:defaultTranscriptionModel}) {
  if(!pcm||!key||signal.aborted) return {text,source:'local' as const};
  const samples=Buffer.from(pcm,'base64');
  if(samples.length<1600||samples.length>256_000||samples.length%2) return {text,source:'local' as const};
  if(!text.trim()&&!hasSpeechEnergy(samples)) return {text,source:'local' as const};
  const form=new FormData();
  form.set('model',model);
  if(language) form.set(model==='gpt-transcribe'?'languages[]':'language',language);
  form.set('file',new Blob([Uint8Array.from(wav(samples))],{type:'audio/wav'}),'command.wav');
  try {
    const response=await fetch('https://api.openai.com/v1/audio/transcriptions',{
      method:'POST',headers:{Authorization:'Bearer '+key},body:form,
      signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])
    });
    if(!response.ok) {
      onError?.(response.status===401?'API key rejected':response.status===429?'Rate limit or quota exceeded':`OpenAI error (HTTP ${response.status})`);
      await response.body?.cancel();
      return {text,source:'fallback' as const};
    }
    const result=z.object({text:z.string().trim().min(1).max(4000)}).safeParse(await response.json());
    if(result.success&&!signal.aborted) return {text:result.data.text,source:'openai' as const};
    onError?.('No usable transcript');
  } catch(error) {
    onError?.(error instanceof Error&&error.name==='TimeoutError'?'Timed out after 6 seconds':'Could not reach OpenAI');
  }
  return {text,source:'fallback' as const};
}

export async function probeTranscription(language:VoiceLanguage|undefined,model:TranscriptionModel,key:string,signal:AbortSignal) {
  // Synthetic eSpeak clips, 16 kHz mono signed PCM. Never use a user's recording.
  const {readFileSync}=await import('node:fs');
  const pcm=readFileSync(new URL(`./probe-${language??'en'}.pcm`,import.meta.url)).toString('base64');
  let error='No online transcript';
  const result=await transcribeCommand({type:'transcript',text:'',pcm},language,signal,{key,model,onError:reason=>{error=reason;}});
  if(result.source!=='openai') return error;
  const words=result.text.toLowerCase().replace(/[^a-z]+/g,' ').trim();
  return words===(language==='de'?'der himmel ist blau':'the sky is blue')?null:'OpenAI responded but misheard the test phrase';
}

function hasSpeechEnergy(samples:Buffer) {
  let voicedBlocks=0;
  for(let offset=0;offset+1600<=samples.length;offset+=1600) {
    let sum=0;
    let squares=0;
    for(let i=offset;i<offset+1600;i+=2) {
      const sample=samples.readInt16LE(i);
      sum+=sample;
      squares+=sample*sample;
    }
    if(squares/800-(sum/800)**2>180**2&&++voicedBlocks>=2) return true;
  }
  return false;
}

export async function checkWakeWord(word:string,language:VoiceLanguage) {
  let missing:string[];
  try {
    const {stdout}=await promisify(execFile)(python(),[listener,'--check-word',word.toLowerCase()],
      {timeout:15_000,maxBuffer:8192,env:voiceEnvironment(language)});
    missing=z.array(z.string()).parse(JSON.parse(stdout));
  } catch(error) {
    throw new Error('Could not load or check the local voice model. Please try again.',{cause:error});
  }
  if(missing.length) throw new Error('The selected voice model does not recognize: '+missing.join(', '));
}

export async function captureWakeWord(language:VoiceLanguage,signal:AbortSignal,onReady:()=>void) {
  const abort=AbortSignal.any([signal,AbortSignal.timeout(20_000)]);
  abort.throwIfAborted();
  const child=spawn(python(),[listener,'--capture-wake-word'],{stdio:['ignore','pipe','inherit'],env:voiceEnvironment(language)});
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

export function startVoice(language:VoiceLanguage,wakeWords:string[],onWake:(word:string)=>Promise<'capture'|'capture-cloud'|'skip'>,onTranscript:(result:Transcript)=>Promise<void>,onReady:(ready:boolean)=>void,onExit:()=>void=()=>{}) {
  const child=spawn(python(),[listener],{stdio:['pipe','pipe','inherit'],env:{...voiceEnvironment(language),XPLORER_WAKE_WORDS:JSON.stringify(wakeWords)}});
  child.stdin.on('error',()=>onReady(false));
  const lines=createInterface({input:child.stdout});
  lines.on('line',async line=>{
    try {
      const result=schema.parse(JSON.parse(line));
      if(result.type==='ready') onReady(true);
      if(result.type==='wake') child.stdin.write((await onWake(result.word))+'\n');
      if(result.type==='transcript') await onTranscript(result);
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
