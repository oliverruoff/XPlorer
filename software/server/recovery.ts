import {randomUUID} from 'node:crypto';
import type {Pose} from './schema.ts';

export type Decision='retry'|'left'|'right'|'stop';
export type Incident={error:string;pose:Pose;goal:Pose;revision:string};
export type Help=(incident:Incident,signal:AbortSignal)=>Promise<Decision>;

// A connected terminal must keep polling. One outstanding request, no queued drives.
export class Recovery {
  private seen=-Infinity;
  private pending?:{event:Incident&{id:string};finish:(choice:Decision)=>void};
  poll(){this.seen=performance.now();return this.pending?.event??null;}
  disconnect(){this.seen=-Infinity;this.pending?.finish('stop');}
  decide(id:string,choice:Decision){
    if(this.pending?.event.id!==id)return false;
    this.pending.finish(choice);return true;
  }
  ask:Help=(incident,signal)=>{
    if(signal.aborted||performance.now()-this.seen>3500||this.pending)return Promise.resolve('stop');
    return new Promise<Decision>(resolve=>{
      const stop=()=>finish('stop');
      const timer=setTimeout(stop,45000);
      const finish=(choice:Decision)=>{
        clearTimeout(timer);signal.removeEventListener('abort',stop);this.pending=undefined;resolve(choice);
      };
      this.pending={event:{...incident,id:randomUUID()},finish};
      signal.addEventListener('abort',stop,{once:true});
    });
  };
}
