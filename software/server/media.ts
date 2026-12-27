import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import type {Camera} from './camera.ts';
import {mediaSchemas,type MediaTool,type Mood,type SoundCue} from './media-schema.ts';
import {audioRate,robotSound,wav,petSound,type PetCall} from './sounds.ts';
import {PetVoice,type Voice} from './pet-voice.ts';
import {captureTrainedWake,captureWakeWord,voiceEnvironment,voiceModel,type TrainedWake,type VoiceLanguage} from './voice.ts';

type Item={id:string;kind:'photo'|'audio';mimeType:'image/jpeg'|'audio/wav';createdAt:number;seconds?:number;simulated?:boolean};
const maxAge=30*60_000;

function run(program:string,args:string[],signal:AbortSignal,timeout:number,input?:Buffer,env?:NodeJS.ProcessEnv) {
  return new Promise<Buffer>((resolve,reject)=>{
    const child=execFile(program,args,{signal,timeout,env,encoding:'buffer',maxBuffer:400_000},(error,stdout)=>{
      if(error) reject(new Error(signal.aborted?'Audio cancelled':program+' could not complete'));
      else resolve(stdout);
    });
    child.stdin?.on('error',()=>{});
    child.stdin?.end(input);
  });
}

export class Media {
  private entries=new Map<string,{item:Item;bytes:Buffer}>();
  private audio:AbortController|null=null;
  private cameraActive=false;
  private enabled:boolean;
  private simulated:boolean;
  private camera:Camera;
  private broadcast:(type:string,data:unknown)=>void;
  pauseVoice:(playing:boolean)=>Promise<void>=async()=>{};
  resumeVoice:()=>void=()=>{};
  voiceLanguage:()=>VoiceLanguage=()=>'en';
  petVoice=new PetVoice();
  voice:()=>Voice=()=>'chirps';
  speechEnabled=true;
  private speaking?:AbortController;
  setSpeech(enabled:boolean){
    this.speechEnabled=enabled;
    if(!enabled)this.speaking?.abort();
  }
  speechError:string|null=null;

  constructor(camera:Camera,enabled:boolean,simulated:boolean,broadcast:(type:string,data:unknown)=>void) {
    this.camera=camera;
    this.enabled=enabled;
    this.simulated=simulated;
    this.broadcast=broadcast;
  }

  stop() { this.audio?.abort(); }
  get busy(){return !!this.audio||this.cameraActive;}
  private liveSession:AbortSignal|null=null;
  private playback:Promise<unknown>|null=null;
  private talking=false;
  get liveTalking(){return this.talking;}
  get canPlayWhileListening(){return !!this.liveSession&&!this.talking&&!this.playback;}
  liveAudio(signal:AbortSignal,action:(abort:AbortSignal,claimSpeaker:()=>boolean,releaseSpeaker:()=>void)=>Promise<void>) {
    return this.withAudio('live-audio',signal,async abort=>{
      this.liveSession=abort;
      try{
        await action(abort,()=>{
          if(this.playback||this.talking||abort.aborted)return false;
          this.talking=true;
          return true;
        },()=>{this.talking=false;});
      }finally{
        this.liveSession=null;
        this.talking=false;
        await this.playback?.catch(()=>{});
      }
    });
  }
  captureWakeWord(signal:AbortSignal,onReady:()=>void) {
    const language=this.voiceLanguage();
    return this.withAudio('listening',signal,abort=>captureWakeWord(language,abort,onReady));
  }

  captureTrainedWake(signal:AbortSignal,onReady:()=>void,trained?:TrainedWake) {
    return this.withAudio('listening',signal,abort=>captureTrainedWake(this.voiceLanguage(),abort,onReady,trained));
  }

  async setVolume(percent:number) {
    if(this.simulated) return;
    const card=process.env.XPLORER_MIXER_CARD;
    if(!card) throw new Error('Speaker mixer is not configured');
    await run('amixer',['-q','-c',card,'sset','PCM',percent+'%'],AbortSignal.timeout(3000),3000);
  }

  async previewVolume() {
    if(this.simulated) return;
    await this.withAudio('playing',undefined,abort=>this.speaker(robotSound('wake-acknowledged'),abort));
  }

  expire() {
    for(const [id,entry] of this.entries) if(Date.now()-entry.item.createdAt>=maxAge) this.entries.delete(id);
  }

  get(id:string) { this.expire();return this.entries.get(id); }
  clear() { this.entries.clear(); }

  private save(kind:Item['kind'],bytes:Buffer,seconds?:number) {
    this.expire();
    if(this.entries.size===20) this.entries.delete(this.entries.keys().next().value!);
    const item:Item={id:randomUUID(),kind,mimeType:kind==='photo'?'image/jpeg':'audio/wav',createdAt:Date.now(),seconds,simulated:kind==='audio'&&this.simulated};
    this.entries.set(item.id,{item,bytes});
    return item;
  }

  async sound(mood:SoundCue,signal?:AbortSignal,voiceOwnsMicrophone=false,call?:PetCall) {
    signal?.throwIfAborted();
    if(this.simulated) this.broadcast('mood',mood);
    else await this.withAudio('playing',signal,async abort=>{
      await this.speaker(call?petSound(call):robotSound(mood),abort);
      this.broadcast('mood',mood);
    },!voiceOwnsMicrophone);
    return {status:this.simulated?'simulated':'completed',mood};
  }

  async speak(text:string,mood:Mood='attention',pitch=0,signal?:AbortSignal) {
    signal?.throwIfAborted();
    if(!this.speechEnabled)return this.sound(mood,signal);
    const speech=new AbortController();
    try {
      if(!this.simulated) await this.withAudio('playing',signal,async playback=>{
        this.speaking=speech;
        const abort=AbortSignal.any([playback,speech.signal]);
        if(!this.speechEnabled)return;
        this.speechError=null;
        const data=await this.petVoice.render(this.voice(),text,mood,pitch,abort).catch(()=>{
          abort.throwIfAborted();
          this.speechError='Stimme nicht verfügbar – Piepsen aktiv';
          return robotSound('confused');
        });
        abort.throwIfAborted();
        await this.speaker(data,abort);
      });
    } catch(error) {
      if(!speech.signal.aborted||signal?.aborted)throw error;
    } finally {
      if(this.speaking===speech)this.speaking=undefined;
    }
    this.broadcast('mood',mood);
    return {status:this.simulated?'simulated':'completed',mood};
  }

  private speaker(data:Buffer,signal:AbortSignal) {
    const device=process.env.XPLORER_SPEAKER??'default';
    return run('aplay',['-q','-D',device],signal,25_000,data);
  }

  private async withAudio<T>(status:string,signal:AbortSignal|undefined,action:(abort:AbortSignal)=>Promise<T>,pause=true) {
    // Live listening has already paused wake detection and only owns the microphone.
    if(status==='playing'&&this.audio&&this.canPlayWhileListening){
      // Closing the listener must not cut off a sentence; stop() still cancels it.
      const abort=signal?AbortSignal.any([signal,this.audio.signal]):this.audio.signal;
      abort.throwIfAborted();
      const playback=this.playback=action(abort);
      try{return await playback;}
      finally{this.playback=null;}
    }
    if(this.audio) throw new Error('Audio device is already in use');
    const controller=new AbortController();
    const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    this.audio=controller;
    this.broadcast('media-activity',status);
    try {
      if(pause) await this.pauseVoice(status==='playing');
      combined.throwIfAborted();
      return await action(combined);
    } finally {
      this.audio=null;
      this.broadcast('media-activity',null);
      if(pause) this.resumeVoice();
    }
  }

  async command(tool:MediaTool,body:unknown,signal?:AbortSignal):Promise<unknown> {
    signal?.throwIfAborted();
    if(tool==='speak') {
      const {text,mood,pitch}=mediaSchemas.speak.parse(body);
      return this.speak(text,mood,pitch,signal);
    }
    const args=mediaSchemas[tool].parse(body) as {id?:string;seconds?:number;mood?:Mood};
    switch(tool) {
      case 'get-media-capabilities': return {camera:this.enabled,microphone:!this.simulated,speaker:!this.simulated,
        simulated:this.simulated,localTranscription:!!voiceModel(this.voiceLanguage()),maxRecordingSeconds:10,retentionMinutes:30,audioBusy:!!this.audio};
      case 'list-media': this.expire();return [...this.entries.values()].map(entry=>entry.item);
      case 'delete-media': return {deleted:this.entries.delete(args.id!)};
      case 'express-mood': return this.sound(args.mood!,signal);
      case 'take-photo':
        if(!this.enabled) throw new Error('Camera unavailable');
        if(this.cameraActive) throw new Error('A photo is already being captured');
        this.cameraActive=true;
        try { return this.save('photo',await this.camera.snapshot(signal)); }
        finally { this.cameraActive=false; }
      case 'analyze-photo': {
        const entry=this.get(args.id!);
        if(entry?.item.kind!=='photo') throw new Error('Photo unavailable or expired');
        return entry.item;
      }
      case 'record-audio': {
        const seconds=args.seconds!;
        if(this.simulated) return this.save('audio',wav(Buffer.alloc(seconds*audioRate*2)),seconds);
        const pcm=await this.withAudio('recording',signal,abort=>run('arecord',
          ['-q','-D',process.env.XPLORER_MIC??'default','-t','raw','-f','S16_LE','-r',String(audioRate),'-c','1','-d',String(seconds)],
          abort,(seconds+4)*1000));
        if(pcm.length!==seconds*audioRate*2) throw new Error('Microphone returned an incomplete recording');
        return this.save('audio',wav(pcm),seconds);
      }
      case 'transcribe-audio': {
        const entry=this.get(args.id!);
        if(entry?.item.kind!=='audio') throw new Error('Audio recording unavailable or expired');
        const language=this.voiceLanguage();
        if(this.simulated||!voiceModel(language)) throw new Error('Local transcription is not configured');
        return this.withAudio('transcribing',signal,async abort=>{
          const stdout=await run(process.env.XPLORER_VOICE_PYTHON??'python3',['software/voice/transcribe.py'],abort,25_000,entry.bytes,voiceEnvironment(language));
          const {text}=JSON.parse(stdout.toString());
          if(typeof text!=='string') throw new Error('Transcription result unavailable');
          return {id:entry.item.id,text,recognized:text.length>0};
        },false);
      }
      case 'play-audio': {
        const entry=this.get(args.id!);
        if(entry?.item.kind!=='audio') throw new Error('Audio recording unavailable or expired');
        if(this.simulated) return {status:'simulated',id:entry.item.id};
        await this.withAudio('playing',signal,abort=>this.speaker(entry.bytes,abort));
        return {status:'completed',id:entry.item.id};
      }
    }
  }
}
