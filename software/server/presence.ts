import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {Camera} from './camera.ts';

const directory=process.env.XPLORER_PRESENCE_DIR??join(homedir(),'xplorer-runtime/presence');
const python=join(directory,'bin/python'),model=join(directory,'yunet.onnx');
export const presenceInstalled=()=>existsSync(python)&&existsSync(model);

export async function look(camera:Camera,signal:AbortSignal){
  // Let auto-exposure settle. Never put these frames into the media library.
  await camera.peek(signal);
  await delay(350,undefined,{signal});
  const first=await camera.peek(signal);
  await delay(300,undefined,{signal});
  const second=await camera.peek(signal);
  signal.throwIfAborted();
  return new Promise<boolean>((resolve,reject)=>{
    const child=execFile(python,['software/voice/presence.py',model],{signal,timeout:8000},(error,out)=>{
      if(error||!/^[01]$/.test(out.trim()))reject(Error('Lokale Gesichtserkennung fehlgeschlagen.'));
      else resolve(out.trim()==='1');
    });
    child.stdin?.on('error',()=>{});
    for(const frame of [first,second]){
      const length=Buffer.alloc(4);
      length.writeUInt32BE(frame.length);
      child.stdin?.write(length);
      child.stdin?.write(frame);
    }
    child.stdin?.end();
  });
}

export class Visits {
  private present=false;
  private misses=0;
  private nextGreeting=0;
  observe(found:boolean,now=Date.now()){
    if(!found){
      if(++this.misses>=2)this.present=false;
      return false;
    }
    this.misses=0;
    const greet=!this.present&&now>=this.nextGreeting;
    this.present=true;
    if(greet)this.nextGreeting=now+15*60_000;
    return greet;
  }
}
