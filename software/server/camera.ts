import {spawn,type ChildProcess} from 'node:child_process';
import type {ServerResponse} from 'node:http';
import {EventEmitter} from 'node:events';

export class Camera {
  private child:ChildProcess|null=null;
  private viewers=new Set<ServerResponse>();
  private buffer=Buffer.alloc(0);
  private events=new EventEmitter();
  private snapshots=0;
  private peeking=false;
  private closing=false;
  private paused=false;
  pause(paused:boolean){
    this.paused=paused;
    if(paused)this.child?.kill();
    else if(this.viewers.size)this.start();
  }
  private idleTimer?:ReturnType<typeof setTimeout>;

  attach(response:ServerResponse) {
    response.writeHead(200,{'Content-Type':'multipart/x-mixed-replace; boundary=xplorer','Cache-Control':'no-store'});
    this.viewers.add(response);
    response.on('close',()=>{this.viewers.delete(response);this.idle();});
    this.start();
  }

  // A local presence check may use the camera in light standby. Keep
  // paused streams paused and never forward these frames to viewers.
  async peek(signal:AbortSignal){
    this.peeking=true;
    try{return await this.snapshot(signal);}
    finally{this.peeking=false;}
  }

  async snapshot(signal?:AbortSignal):Promise<Buffer> {
    return this.snapshotWith(()=>null,signal).then(({jpeg})=>jpeg);
  }

  async snapshotWith<T>(sample:()=>T,signal?:AbortSignal):Promise<{jpeg:Buffer;receivedAt:number;sample:T}> {
    const timeout=AbortSignal.timeout(10_000);
    const abort=signal?AbortSignal.any([signal,timeout]):timeout;
    this.snapshots++;
    try {
      return await this.capture(sample,abort);
    } catch { throw new Error(signal?.aborted?'Photo cancelled':'Camera did not provide a fresh frame'); }
    finally { this.snapshots--;this.idle(); }
  }

  private capture<T>(sample:()=>T,signal:AbortSignal) {
    return new Promise<{jpeg:Buffer;receivedAt:number;sample:T}>((resolve,reject)=>{
      if(signal.aborted){reject(signal.reason);return;}
      const receive=(jpeg:Buffer,receivedAt:number)=>{
        cleanup();
        try {resolve({jpeg,receivedAt,sample:sample()});} catch(error){reject(error);}
      };
      const fail=(error:unknown)=>{cleanup();reject(error);};
      const abort=()=>fail(signal.reason);
      const cleanup=()=>{
        this.events.off('frame',receive);
        this.events.off('error',fail);
        signal.removeEventListener('abort',abort);
      };
      this.events.once('frame',receive);
      this.events.once('error',fail);
      signal.addEventListener('abort',abort,{once:true});
      this.start();
    });
  }

  private idle() {
    clearTimeout(this.idleTimer);
    if((this.viewers.size&&!this.paused)||this.snapshots) return;
    this.idleTimer=setTimeout(()=>this.child?.kill(),600);
    this.idleTimer.unref();
  }

  private start() {
    clearTimeout(this.idleTimer);
    if(this.child||this.closing||(this.paused&&!this.peeking)) return;
    this.buffer=Buffer.alloc(0);
    const child=spawn('rpicam-vid',['--nopreview','--timeout','0','--width','640','--height','480','--framerate','10','--codec','mjpeg','--hflip','--vflip','--output','-'],{stdio:['ignore','pipe','ignore']});
    this.child=child;
    child.stdout.on('data',(data:Buffer)=>this.frames(data));
    const close=()=>{
      if(this.child!==child) return;
      this.child=null;
      if(child.killed&&!this.closing&&(this.viewers.size||this.snapshots)) { this.start();return; }
      for(const viewer of this.viewers) viewer.end();
      this.viewers.clear();
      if(this.events.listenerCount('error')) this.events.emit('error',new Error('Camera closed'));
    };
    child.on('error',close);
    child.on('close',close);
  }

  close() {
    this.closing=true;
    clearTimeout(this.idleTimer);
    for(const viewer of this.viewers) viewer.end();
    this.viewers.clear();
    if(this.events.listenerCount('error')) this.events.emit('error',new Error('Camera closed'));
    this.child?.kill();
  }

  private frames(data:Buffer) {
    this.buffer=Buffer.concat([this.buffer,data]);
    while(this.buffer.length>=2) {
      const start=this.buffer.indexOf(Buffer.from([0xff,0xd8]));
      if(start<0) { this.buffer=this.buffer.subarray(-1); return; }
      const end=this.buffer.indexOf(Buffer.from([0xff,0xd9]),start+2);
      if(end<0) { this.buffer=this.buffer.length>2_000_000?Buffer.alloc(0):this.buffer.subarray(start); return; }
      const jpeg=this.buffer.subarray(start,end+2);
      this.buffer=this.buffer.subarray(end+2);
      this.events.emit('frame',jpeg,Date.now());
      if(this.paused)continue;
      const frame=Buffer.concat([Buffer.from('--xplorer\r\nContent-Type: image/jpeg\r\nContent-Length: '+jpeg.length+'\r\n\r\n'),jpeg,Buffer.from('\r\n')]);
      for(const viewer of this.viewers) if(!viewer.writableNeedDrain) viewer.write(frame);
    }
  }
}
