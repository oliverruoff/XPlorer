import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {z} from 'zod';
import type {Camera} from './camera.ts';
import type {WheelSample,ScanSample,ImuSample} from './hardware.ts';
import {scanObstruction} from './navigation.ts';
import {navigationGrid} from './planning.ts';
import type {Pose,Revision} from './schema.ts';
import {pivotWheelDuty} from '../drive-speed.ts';

const directory=process.env.XPLORER_VISION_DIR??join(homedir(),'xplorer-runtime/vision');
const python=join(process.env.XPLORER_PRESENCE_DIR??join(homedir(),'xplorer-runtime/presence'),'bin/python');
export const visionInstalled=()=>existsSync(python)&&existsSync(join(directory,'ssd.tflite'))&&existsSync(join(directory,'lib/ai_edge_litert'));
const unit=z.number().min(0).max(1);
const box=z.object({label:z.string(),score:unit,x:unit,y:unit,w:unit,h:unit});
export type Box=z.infer<typeof box>;
export type Frame={at:number;boxes:Box[]};

// Pull a fresh frame only after processing the previous one. There is no
// video queue to drain when inference falls behind the camera.
export class Vision {
  private worker=spawn(python,['-I','software/voice/vision.py',directory],{stdio:['pipe','pipe','ignore']});
  private lines=createInterface({input:this.worker.stdout})[Symbol.asyncIterator]();
  private ready=false;
  private failed=new AbortController();
  private emit:(boxes:Box[])=>void;
  constructor(emit:(boxes:Box[])=>void=()=>{}){
    this.emit=emit;
    const fail=()=>this.failed.abort(Error('Lokale Objekterkennung beendet.'));
    this.worker.once('error',fail).once('exit',fail);
    this.worker.stdin.on('error',fail);
  }
  close(){this.worker.kill();}
  private async read(signal:AbortSignal){
    signal.throwIfAborted();
    const stop=()=>this.close();
    signal.addEventListener('abort',stop,{once:true});
    try{
      const line=await this.lines.next();
      signal.throwIfAborted();
      if(line.done)throw Error('Kein Ergebnis der Objekterkennung.');
      return line.value;
    }finally{signal.removeEventListener('abort',stop);}
  }
  async next(camera:Camera,cancel:AbortSignal):Promise<Frame>{
    const signal=AbortSignal.any([cancel,this.failed.signal,AbortSignal.timeout(this.ready?3000:10000)]);
    if(!this.ready){
      if(await this.read(signal)!=='ready')throw Error('Objektmodell nicht bereit.');
      this.ready=true;
    }
    const {jpeg,receivedAt}=await camera.snapshotWith(()=>null,signal);
    signal.throwIfAborted();
    const header=Buffer.alloc(4);
    header.writeUInt32BE(jpeg.length);
    this.worker.stdin.write(header);
    this.worker.stdin.write(jpeg);
    const boxes=z.array(box).parse(JSON.parse(await this.read(signal)));
    this.emit(boxes);
    return {at:receivedAt,boxes};
  }
}

export function sameTarget(a:Box,b:Box){
  if(a.label!==b.label||Math.min(a.h,b.h)<.1||Math.min(a.w,b.w)<.035)return false;
  const overlap=(x:number,w:number,y:number,h:number)=>Math.max(0,Math.min(x+w/2,y+h/2)-Math.max(x-w/2,y-h/2));
  const area=overlap(a.x,a.w,b.x,b.w)*overlap(a.y,a.h,b.y,b.h);
  return area/(a.w*a.h+b.w*b.h-area)>.34;
}

export function confirmedPerson(first:Frame,second:Frame){
  const people=(f:Frame)=>f.boxes.filter(b=>b.label==='person'&&b.score>=.6);
  return people(second).some(b=>people(first).some(a=>sameTarget(a,b)));
}

export class FollowMotion {
  private frame:Frame;
  private target:Box;
  private ended='';
  private until=performance.now()+10_000;
  private origin;
  private previous;
  private travel=0;
  private turned=0;
  private grid;
  private position:()=>Pose|null;
  constructor(first:Frame,second:Frame,wheels:WheelSample,map:Revision,position:()=>Pose|null){
    this.frame=first;
    this.target=first.boxes.find(b=>b.label==='person')!;
    if(!this.target||this.target.score<.6||first.boxes.filter(b=>b.label==='person').length!==1)
      throw Error('Keine einzelne Person sicher erkannt.');
    this.origin=this.previous=wheels.pose!;
    this.grid=navigationGrid(map,.12);
    this.position=position;
    this.observe(second);
    if(this.ended)throw Error(this.ended);
  }
  observe(frame:Frame){
    if(this.ended)return;
    const people=frame.boxes.filter(b=>b.label==='person');
    if(people.length!==1||people[0].score<.55||!sameTarget(this.target,people[0])||
       frame.at<=this.frame.at||frame.at-this.frame.at>500){
      this.ended='Person nicht mehr eindeutig im Blick.';
      return;
    }
    this.target=people[0];
    this.frame=frame;
  }
  lost(){this.ended='Videostream unterbrochen.';}
  update(wheels:WheelSample,_imu:ImuSample,scan:ScanSample|null,now:number):
    {duty:[number,number];result?:never}|{duty?:never;result:{status:string;detail:string;distanceCm:number}}{
    const pose=this.position(),p=wheels.pose;
    if(!p||!pose||p.segment!==this.origin.segment||!wheels.velocityMode||!scan||scan.yaw===null||
        Date.now()-scan.observedAt>300||scan.observedAt>Date.now())throw Error('Folgen gestoppt. Positions- oder Sensordaten fehlen.');
    this.travel+=Math.hypot(p.x-this.previous.x,p.y-this.previous.y);
    this.turned+=Math.abs(Math.atan2(Math.sin(p.yaw-this.previous.yaw),Math.cos(p.yaw-this.previous.yaw)));
    this.previous=p;
    const finish=(detail:string)=>({result:{status:'completed',detail,distanceCm:Math.round(this.travel*100)}});
    if(this.ended)return finish(this.ended);
    if(now>=this.until||this.travel>=1||this.turned>1.3)return finish('Kurze Begleitung beendet.');
    const age=Date.now()-this.frame.at;
    if(age<0||age>420)return finish('Kamerabild veraltet.');
    const offset=.5-this.target.x;
    const turn=Math.abs(offset)>.13?Math.sign(offset):0;
    const ahead={x:pose.x+.35*Math.cos(pose.heading),y:pose.y+.35*Math.sin(pose.heading)};
    if(!this.grid.segment(pose,turn?pose:ahead))throw Error('Folgeweg auf der Karte gesperrt.');
    const fault=scanObstruction(scan,turn?turn*.35:null);
    if(fault)throw Error(fault);
    if(turn)return {duty:pivotWheelDuty(turn,82)};
    // Require corroborating range samples in front. Stop short of the
    // nearest surface, even if the detector still reports a distant person.
    let nearest=Infinity,hits=0;
    for(const [i,r] of scan.ranges.entries()){
      if(r===null)continue;
      const a=(i-180)*Math.PI/180+scan.yaw;
      if(Math.cos(a)<Math.cos(.29))continue;
      nearest=Math.min(nearest,r);
      if(r<3.2)hits++;
    }
    if(this.target.h>.83||hits<3||nearest<1.15)return {duty:[0,0] as [number,number]};
    return {duty:[82,82] as [number,number]};
  }
}
