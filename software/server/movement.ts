import {clearance,inChassis,lidarBehindAxle} from './chassis.ts';
import type {ImuSample,ScanSample,WheelSample} from './hardware.ts';
import {scanObstruction} from './navigation.ts';

export type MotorStep={left:number;right:number;ms:number};
export const maxMovementMs=5000;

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
  finish() {
    const steps=this.steps.filter(step=>step.ms>0);
    while(steps.length&&!steps.at(-1)!.left&&!steps.at(-1)!.right)steps.pop();
    const durationMs=steps.reduce((total,step)=>total+step.ms,0);
    if(!steps.length||durationMs>maxMovementMs)return null;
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
    const linear=(left+right)/2,angular=(right-left)/2;
    const direction=linear<0?-1:1;
    const horizon=Math.min(.24,(step.end-elapsed)/1000+.12);
    const fault=scan&&scanObstruction(scan,angular||null,undefined,direction,(x,y)=>[0,.25,.5,.75,1].some(part=>{
      // Check the remaining pulse with stopping reserve, capped by the motor watchdog horizon.
      const yaw=part*angular/180*1.65*horizon,shift=part*linear/180*.24*horizon;
      const u=x-lidarBehindAxle-shift*Math.cos(yaw/2),v=y-shift*Math.sin(yaw/2);
      return inChassis(u*Math.cos(yaw)+v*Math.sin(yaw)+lidarBehindAxle,-u*Math.sin(yaw)+v*Math.cos(yaw),clearance+.005);
    }));
    if(fault)throw Error(fault);
    return {duty:[left,right]} as const;
  }
}
