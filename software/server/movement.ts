import {clearance,inChassis,lidarBehindAxle} from './chassis.ts';
import type {ImuSample,ScanSample,WheelSample} from './hardware.ts';
import {scanObstruction} from './navigation.ts';
import type {Pose} from './schema.ts';

export type MotorStep={left:number;right:number;ms:number};
export const maxMovementMs=5000;
export const maxDockRecordingMs=60_000;
export function atDockRecordingStart(pose:Pose,start:Pose) {
  const heading=pose.heading-start.heading;
  return Math.hypot(pose.x-start.x,pose.y-start.y)<=.025&&
    Math.abs(Math.atan2(Math.sin(heading),Math.cos(heading)))<=.10;
}

export class DockStartMissed extends Error {
  constructor(){super('Startpunkt und Ausrichtung der Aufnahme nicht genau genug erreicht.');}
}

export class MovementCapture {
  private readonly steps:MotorStep[]=[];
  private current:{left:number;right:number;at:number}|undefined;
  observe(left:number,right:number,now:number) {
    if(!this.current&&!left&&!right)return;
    if(this.current?.left===left&&this.current.right===right)return;
    if(this.current){
      const {left,right,at}=this.current;
      this.steps.push({left,right,ms:Math.round(now-at)});
    }
    this.current={left,right,at:now};
  }
  finish(limit=maxMovementMs) {
    const steps=this.steps.filter(step=>step.ms>0);
    while(steps.length&&!steps.at(-1)!.left&&!steps.at(-1)!.right)steps.pop();
    const durationMs=steps.reduce((total,step)=>total+step.ms,0);
    if(!steps.length||durationMs>limit)return null;
    return {steps,durationMs};
  }
}

export class MovementReplay {
  private start:number|undefined;
  private stopAt:number|undefined;
  private readonly steps;
  private readonly origin;
  private previous:ImuSample|undefined;
  private rotation=0;
  private distance=0;
  private position;

  constructor(steps:MotorStep[],wheels:WheelSample) {
    this.origin=wheels.pose!;
    this.position=this.origin;
    let end=0;
    this.steps=steps.map(step=>({...step,end:end+=step.ms}));
    if(!end||end>maxMovementMs)throw Error('Ungültige Bewegungsaufnahme.');
  }

  update(wheels:WheelSample,imu:ImuSample,scan:ScanSample|null,now:number) {
    const pose=wheels.pose!;
    if(pose.segment!==this.origin.segment)throw Error('Radodometrie wurde zurückgesetzt.');
    this.distance+=Math.hypot(pose.x-this.position.x,pose.y-this.position.y);
    this.position=pose;
    if(this.previous&&imu.observedAt>this.previous.observedAt){
      const dt=(imu.observedAt-this.previous.observedAt)/1000;
      if(dt>.25)throw Error('Gyro-Messung unterbrochen.');
      this.rotation+=dt*Math.max(0,Math.abs(imu.yawRate)-.08);
    }
    this.previous=imu;
    if(this.distance>.55||this.rotation>2.1)throw Error('Bewegungsgrenze erreicht.');
    this.start??=now;
    const elapsed=now-this.start;
    const step=this.steps.find(step=>elapsed<step.end);
    if(!step){
      this.stopAt??=now;
      if(now-this.stopAt<170||!wheels.motorDuty?.every(duty=>duty===0))return {duty:[0,0]} as const;
      if(this.distance<.008&&this.rotation<.06)throw Error('Keine ausreichende Bewegung gemessen.');
      return {result:{status:'completed',distanceCm:Math.round(this.distance*100),turnDegrees:Math.round(this.rotation*180/Math.PI)}};
    }
    const {left,right}=step;
    if(!left&&!right)return {duty:[0,0]} as const;
    const horizon=Math.min(.24,(step.end-elapsed)/1000+.12);
    checkMovementScan(scan,left,right,horizon);
    return {duty:[left,right]} as const;
  }
}

function checkMovementScan(scan:ScanSample|null,left:number,right:number,horizon:number) {
  const linear=(left+right)/2,angular=(right-left)/2;
  const fault=scan&&scanObstruction(scan,angular||null,undefined,linear<0?-1:1,(x,y)=>[0,.25,.5,.75,1].some(part=>{
    const yaw=part*angular/180*1.65*horizon,shift=part*linear/180*.24*horizon;
    const u=x-lidarBehindAxle-shift*Math.cos(yaw/2),v=y-shift*Math.sin(yaw/2);
    return inChassis(u*Math.cos(yaw)+v*Math.sin(yaw)+lidarBehindAxle,-u*Math.sin(yaw)+v*Math.cos(yaw),clearance+.005);
  }));
  if(fault)throw Error(fault);
}

const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const distance=(a:Pose,b:Pose)=>Math.hypot(a.x-b.x,a.y-b.y);
const axle=(pose:Pose)=>({...pose,x:pose.x+lidarBehindAxle*Math.cos(pose.heading),y:pose.y+lidarBehindAxle*Math.sin(pose.heading)});

export class DockTraceReplay {
  private readonly points:Pose[]=[];
  private readonly origin;
  private previous:Pose;
  private index=1;
  private progressAt:number|undefined;
  private travelled=0;
  private stopAt:number|undefined;
  private best=Infinity;

  constructor(trace:Pose[],options:{
    start:Pose;wheels:WheelSample;contact:()=>boolean;check:(previous:Pose,pose:Pose)=>void;
  }) {
    this.options=options;
    this.origin=options.wheels.pose!;
    this.previous=options.start;
    for(const sample of trace){
      const point=axle(sample),last=this.points.at(-1);
      if(!last||distance(last,point)>=.018||Math.abs(wrap(point.heading-last.heading))>=.085)this.points.push(point);
    }
    const end=trace.at(-1);
    if(end&&this.points.length&&distance(this.points.at(-1)!,axle(end))>=.008)this.points.push(axle(end));
    if(this.points.length<2)throw Error('Keine ausreichende Bewegung in der Andockaufnahme.');
  }

  private readonly options;

  update(wheels:WheelSample,_imu:ImuSample,scan:ScanSample|null,now:number) {
    const pose=dockOdometryPose(this.options.start,this.origin,wheels);
    const current=axle(pose);
    this.options.check(this.previous,pose);
    this.travelled+=distance(axle(this.previous),current);
    this.previous=pose;
    if(this.stopAt===undefined&&!this.options.contact()){
      while(this.index<this.points.length){
        const from=this.points[this.index-1],target=this.points[this.index];
        const dx=target.x-from.x,dy=target.y-from.y,length=Math.hypot(dx,dy);
        const headingError=wrap(target.heading-current.heading);
        const pivot=length<.014&&Math.abs(wrap(target.heading-from.heading))>=.055;
        const fraction=pivot?0:Math.min(1,Math.max(0,((current.x-from.x)*dx+(current.y-from.y)*dy)/(length*length)));
        const lateral=Math.hypot(current.x-from.x-dx*fraction,current.y-from.y-dy*fraction);
        if(lateral>.055)throw Error('Andocken gestoppt: Roboter hat die aufgezeichnete Fahrspur verlassen.');
        const final=this.index===this.points.length-1;
        if(pivot?Math.abs(headingError)<=.055:distance(current,target)<(final?.010:.013)||!final&&fraction>=.92){
          this.index++;
          this.best=Infinity;
          continue;
        }
        const remaining=pivot?Math.abs(headingError)*.10:distance(current,target);
        if(remaining<this.best-.002){this.best=remaining;this.progressAt=now;}
        if(now-(this.progressAt??now)>2200)throw Error('Andocken gestoppt: kein Fortschritt auf der aufgezeichneten Spur.');
        let left:number,right:number;
        if(pivot){
          right=Math.sign(headingError)*Math.max(42,Math.min(64,Math.round(Math.abs(headingError)*180)));
          left=-right;
        }else{
          const direction=Math.cos(from.heading)*dx+Math.sin(from.heading)*dy<0?-1:1;
          const lookahead=this.points[this.index+1];
          const follow=lookahead&&distance(target,lookahead)>.015&&
            Math.abs(wrap(lookahead.heading-target.heading))<.18&&
            direction*((lookahead.x-target.x)*Math.cos(target.heading)+(lookahead.y-target.y)*Math.sin(target.heading))>0;
          const aim=follow?lookahead:target;
          const bearing=wrap(Math.atan2(aim.y-current.y,aim.x-current.x)-(direction<0?Math.PI:0)-current.heading);
          if(Math.abs(bearing)>.85){
            right=Math.sign(bearing)*58;
            left=-right;
          }else{
            const speed=final?55:68;
            const trim=Math.max(-18,Math.min(18,Math.round(bearing*42)));
            left=direction*speed-trim;
            right=direction*speed+trim;
          }
        }
        checkMovementScan(scan,left,right,.24);
        return {duty:[left,right]} as const;
      }
    }
    this.stopAt??=now;
    if(now-this.stopAt<170||!wheels.motorDuty?.every(duty=>duty===0))return {duty:[0,0]} as const;
    return {result:{status:'completed',distanceCm:Math.round(this.travelled*100)}};
  }
}

export function dockOdometryPose(start:import('./schema.ts').Pose,origin:NonNullable<WheelSample['pose']>,wheels:WheelSample) {
  const pose=wheels.pose!;
  if(pose.segment!==origin.segment)throw Error('Radodometrie wurde zurückgesetzt.');
  const rotation=start.heading-origin.yaw,c=Math.cos(rotation),s=Math.sin(rotation);
  const dx=pose.x-origin.x,dy=pose.y-origin.y;
  const heading=pose.yaw+rotation;
  return {
    x:start.x+dx*c-dy*s+lidarBehindAxle*(Math.cos(start.heading)-Math.cos(heading)),
    y:start.y+dx*s+dy*c+lidarBehindAxle*(Math.sin(start.heading)-Math.sin(heading)),
    heading:Math.atan2(Math.sin(heading),Math.cos(heading))
  };
}
