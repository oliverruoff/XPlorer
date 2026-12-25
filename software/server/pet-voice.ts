import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {existsSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {createInterface} from 'node:readline';
import {z} from 'zod';
import type {Mood} from './media-schema.ts';
import {robotSpeech} from './speech.ts';
import {wav} from './sounds.ts';

export const voices=z.enum(['chirps','piper','fips','studio','nova','coral','eleven']);
export type Voice=z.infer<typeof voices>;
function studioReady(){
  const model=process.env.XPLORER_PIPER_MODEL;
  if(!model)return false;
  const file=join(dirname(model),'studio','alfi.onnx');
  return existsSync(file)&&existsSync(file+'.json');
}
export const availableVoices=()=>voices.options.filter(v=>v==='studio'?studioReady():v==='chirps'||(v==='piper'||v==='fips'?
  !!process.env.XPLORER_PIPER_MODEL:v==='eleven'?!!process.env.ELEVENLABS_API_KEY&&!!process.env.XPLORER_ELEVEN_VOICE:
  !!process.env.OPENAI_API_KEY));

// Vary playback speed smoothly across the phrase. Piper stretches the input
// first so the higher voice still leaves enough time to understand each word.
function inflect(pcm:Buffer,question:boolean,amount:number){
  const n=pcm.length/2,out=Buffer.alloc(Math.ceil(n*1.25)*2);
  let end=n;
  while(end>1&&Math.abs(pcm.readInt16LE(2*(end-1)))<180)end--;
  let written=0;
  for(let i=0;i<n;){
    const index=Math.floor(i),fraction=i-index;
    const a=pcm.readInt16LE(index*2),b=pcm.readInt16LE(Math.min(index+1,n-1)*2);
    out.writeInt16LE(Math.round(a+(b-a)*fraction),written);
    written+=2;
    const t=Math.min(1,i/end);
    const lift=Math.max(0,(t-.82)/.18);
    const contour=Math.sin(2*Math.PI*t)*.65+Math.sin(5*Math.PI*t)*.45+
      lift*(question?2.3:-.7);
    i+=2**(amount*contour/12);
  }
  return out.subarray(0,written);
}

export class PetVoice {
  private worker?:ChildProcessWithoutNullStreams;
  private cache=new Map<string,Buffer>();
  private queue=Promise.resolve();
  private closed=false;
  warm(voice:Voice='piper'){
    const fill=async()=>{
      const signal=AbortSignal.timeout(20000);
      for(const [text,mood] of [['Hallo, schön dass du da bist!','greeting'],['Gestoppt.','attention'],
        ['So?','playful'],['Huhu, du!','greeting'],['Bis später!','relieve'],
        ['Ich bin neugierig. Was machen wir heute?','playful'],['Ich lade gerade. Ganz gemütlich.','relieve']] as const){
        if(this.pending)return;
        await this.render(voice,text,mood,0,signal);
      }
    };
    void fill().catch(()=>{});
  }
  private pending?:{resolve:(pcm:Buffer)=>void;reject:(e:Error)=>void};
  close(){
    this.closed=true;
    this.stopWorker();
  }
  private stopWorker(){
    this.worker?.kill();
    this.worker=undefined;
    this.pending?.reject(Error('Piper stopped'));
    this.pending=undefined;
  }
  private local(text:string,length:number,signal:AbortSignal,studio:boolean){
    if(this.pending)throw Error('Piper busy');
    if(!this.worker){
      const worker=spawn(process.env.XPLORER_PIPER_PYTHON||'python3',['software/voice/pet.py']);
      this.worker=worker;
      worker.stderr.resume();
      const failed=()=>{if(this.worker===worker)this.stopWorker();};
      worker.on('error',failed).on('close',failed);
      worker.stdin.on('error',failed);
      createInterface({input:worker.stdout}).on('line',line=>{
        if(this.worker!==worker)return;
        this.pending?.resolve(Buffer.from(line,'base64'));
        this.pending=undefined;
      });
    }
    const abort=()=>this.stopWorker();
    signal.addEventListener('abort',abort,{once:true});
    return new Promise<Buffer>((resolve,reject)=>{
      this.pending={resolve,reject};
      this.worker!.stdin.write(JSON.stringify({text,length,studio})+'\n');
    }).finally(()=>signal.removeEventListener('abort',abort));
  }
  async render(voice:Voice,line:string,mood:Mood,pitch:number,cancel:AbortSignal){
    cancel.throwIfAborted();
    if(voice==='chirps')return robotSpeech(line,mood,pitch);
    if(!availableVoices().includes(voice))throw Error('Stimme nicht eingerichtet');
    const text=line.replace(/https?:\/\/\S+|[*_`#]/g,'').trim().slice(0,160);
    const version=voice==='studio'?realpathSync(join(dirname(process.env.XPLORER_PIPER_MODEL!),'studio')):null;
    const key=JSON.stringify([voice,text,mood,pitch,version]);
    const cached=this.cache.get(key);
    if(cached)return cached;
    const signal=AbortSignal.any([cancel,AbortSignal.timeout(9000)]);
    const bright=['happy','playful','greeting','success'].includes(mood);
    const soft=['sad','thinking','relieve'].includes(mood);
    let pcm:Buffer;
    const fips=voice==='fips';
    const studio=voice==='studio';
    if(voice==='piper'||fips||studio){
      const task=this.queue.then(()=>{
        signal.throwIfAborted();
        if(this.closed)throw Error('Piper stopped');
        const length=studio?1:fips?(soft?1.36:bright?1.21:1.28):soft?1.19:bright?1.03:1.10;
        return this.local(text,length,signal,studio);
      });
      this.queue=task.then(()=>{},()=>{});
      pcm=await task;
    }else{
      const eleven=voice==='eleven';
      const response=await fetch(eleven?
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(process.env.XPLORER_ELEVEN_VOICE!)}?output_format=pcm_16000`:
        'https://api.openai.com/v1/audio/speech',{
        method:'POST',signal,headers:{'Content-Type':'application/json',...(eleven?
          {'xi-api-key':process.env.ELEVENLABS_API_KEY!}:{Authorization:'Bearer '+process.env.OPENAI_API_KEY})},
        body:JSON.stringify(eleven?{text,model_id:'eleven_flash_v2_5'}:{
          model:'gpt-4o-mini-tts',voice,input:text,response_format:'pcm',
          instructions:`Tiny affectionate pet robot, soft, bright, a little cheeky. Natural, clear, ${mood}.`
        })
      });
      if(!response.ok){await response.body?.cancel();throw Error(`TTS: HTTP ${response.status}`);}
      pcm=Buffer.from(await response.arrayBuffer());
    }
    if(!pcm.length||pcm.length%2)throw Error('Keine Sprachdaten');
    const data=wav(fips?inflect(pcm,text.endsWith('?'),bright?1.2:soft?.45:.8):pcm);
    const base=studio?22050:voice==='piper'||fips||voice==='eleven'?16000:24000;
    const rate=Math.round(base*2**(((fips?5.4:voice==='piper'?2.4:0)+(bright?.6:soft?-.6:0)+pitch)/12));
    data.writeUInt32LE(rate,24);
    data.writeUInt32LE(rate*2,28);
    if(this.cache.size>=32)this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key,data);
    return data;
  }
}
