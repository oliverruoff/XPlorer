import {Worker} from 'node:worker_threads';
import {lidarBehindAxle} from './chassis.ts';
import {odometryFault,type ImuSample,type ScanSample,type WheelSample} from './hardware.ts';
import type {Pose,Revision} from './schema.ts';

const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const sinc=(angle:number)=>Math.abs(angle)<1e-6?1:Math.sin(angle)/angle;
const limit=(value:number,max:number)=>Math.max(-max,Math.min(max,value));
const distance=(a:Pose,b:Pose)=>Math.hypot(a.x-b.x,a.y-b.y);

export class LocalizationEstimator {
  pose:Pose|null=null;
  revision:string|null=null;
  lastFix:number|null=null;
  imuUsed=false;
  mode(now:number) {
    if(!this.pose)return 'uninitialized';
    if((this.candidate?.count??0)>=3&&this.candidate&&
       (Math.hypot(this.candidate.offset.x,this.candidate.offset.y)>.05||Math.abs(this.candidate.offset.heading)>.06))
      return 'recovering';
    return this.lastFix!==null&&now-this.lastFix<1000?'fused':'dead_reckoning';
  }
  private wheel:WheelSample|null=null;
  private imu:ImuSample|null=null;
  private bias=0;
  private parkedSince:number|null=null;
  private history:{at:number;pose:Pose}[]=[];
  private worker:Worker|null=null;
  private workerRevision:string|null=null;
  private pending=false;
  private generation=0;
  private lastScan=-Infinity;
  private waitingScan:ScanSample|null=null;
  private candidate:{at:number;offset:Pose;count:number}|null=null;

  anchor(pose:Pose|null,revision:string|null,wheel:WheelSample|null,now:number) {
    this.generation++;
    this.pose=pose;
    this.revision=revision;
    this.wheel=odometryFault(wheel,now)?null:wheel;
    this.history=pose&&this.wheel?[{at:this.wheel.observedAt,pose}]:[];
    this.lastFix=pose?now:null;
    this.imuUsed=false;
    this.candidate=null;
    this.lastScan=-Infinity;
    this.waitingScan=null;
  }

  close() {
    this.generation++;
    void this.worker?.terminate();
    this.worker=null;
  }

  discardCorrection() {
    this.generation++;
    this.candidate=null;
  }

  predict(wheel:WheelSample|null,imu:ImuSample|null,now:number) {
    const previous=this.wheel;
    const currentImu=imu&&imu.observedAt<=now&&now-imu.observedAt<=230?imu:null;
    const previousImu=this.imu;
    if(currentImu&&(!previousImu||currentImu.observedAt>previousImu.observedAt))this.imu=currentImu;
    if(!this.pose||!wheel?.pose||odometryFault(wheel,now))return this.pose;
    const current=wheel.pose;
    const gap=!!previous&&wheel.observedAt-previous.observedAt>500;
    if(previous?.pose&&(current.segment!==previous.pose.segment||wheel.observedAt<previous.observedAt||gap)){
      const still=wheel.observedAt>=previous.observedAt&&this.parkedSince!==null&&
        previous.observedAt-this.parkedSince>=500&&previous.left===wheel.left&&previous.right===wheel.right&&
        previous.motorDuty?.every(duty=>duty===0)&&wheel.motorDuty?.every(duty=>duty===0)&&
        currentImu&&Math.abs(currentImu.yawRate-this.bias)<.08;
      const lastFix=this.lastFix;
      this.anchor(still?this.pose:null,this.revision,wheel,now);
      if(still)this.lastFix=lastFix;
      return this.pose;
    }
    if(previous?.observedAt===wheel.observedAt)return this.pose;
    this.wheel=wheel;
    if(previous?.pose){
      const old=previous.pose;
      const turn=wrap(current.yaw-old.yaw);
      const middle=old.yaw+turn/2;
      const dx=current.x-old.x,dy=current.y-old.y;
      const travel=(dx*Math.cos(middle)+dy*Math.sin(middle))/sinc(turn/2);
      const parked=wheel.motorDuty?.every(duty=>duty===0)&&Math.hypot(dx,dy)<.0001&&Math.abs(turn)<.001;
      this.parkedSince=parked?(this.parkedSince??wheel.observedAt):null;
      const gyro=currentImu&&previousImu&&currentImu.observedAt>previousImu.observedAt&&
        Math.abs(currentImu.observedAt-wheel.observedAt)<=40&&Math.abs(previousImu.observedAt-previous.observedAt)<=40;
      if(gyro&&this.parkedSince!==null&&now-this.parkedSince>=500&&Math.abs(currentImu.yawRate)<.08&&
         Math.abs(Math.hypot(currentImu.ax,currentImu.ay,currentImu.az)-Math.hypot(previousImu.ax,previousImu.ay,previousImu.az))<.25)
        this.bias+=.08*(currentImu.yawRate-this.bias);
      const gyroTurn=gyro?((currentImu.yawRate+previousImu.yawRate)/2-this.bias)*(wheel.observedAt-previous.observedAt)/1000:turn;
      this.imuUsed=!!gyro&&Math.abs(gyroTurn-turn)<.15;
      const delta=!parked&&this.imuUsed ? .65*gyroTurn+.35*turn : turn;
      const heading=wrap(this.pose.heading+delta),mid=this.pose.heading+delta/2;
      const chord=travel*sinc(delta/2);
      this.pose={
        x:this.pose.x+chord*Math.cos(mid)+lidarBehindAxle*(Math.cos(this.pose.heading)-Math.cos(heading)),
        y:this.pose.y+chord*Math.sin(mid)+lidarBehindAxle*(Math.sin(this.pose.heading)-Math.sin(heading)),heading
      };
    }
    this.history.push({at:wheel.observedAt,pose:this.pose});
    while(this.history.length&&wheel.observedAt-this.history[0].at>2000)this.history.shift();
    return this.pose;
  }

  correct(map:Revision,scan:ScanSample,now:number) {
    if(!this.pose||this.revision!==map.id||scan.yaw===null||scan.observedAt>now)return;
    const newest=this.history.at(-1)?.at??-Infinity;
    const waiting=this.waitingScan;
    this.waitingScan=scan.observedAt>newest?scan:null;
    if(scan.observedAt>newest&&waiting&&waiting.observedAt<=newest)scan=waiting;
    if(this.pending||
       now-scan.observedAt>=300||scan.observedAt-this.lastScan<200)return;
    const after=this.history.findIndex(frame=>frame.at>=scan.observedAt);
    if(after<0)return;
    const end=this.history[after];
    const start=end.at===scan.observedAt?end:this.history[after-1];
    if(!start||end.at-start.at>250)return;
    const fraction=end.at===start.at?0:(scan.observedAt-start.at)/(end.at-start.at);
    const estimate={
      x:start.pose.x+fraction*(end.pose.x-start.pose.x),
      y:start.pose.y+fraction*(end.pose.y-start.pose.y),
      heading:wrap(start.pose.heading+fraction*wrap(end.pose.heading-start.pose.heading))
    };
    const prior=this.candidate;
    const recovery=now-(this.lastFix??0)>4000||!!prior&&Math.hypot(prior.offset.x,prior.offset.y)>.25;
    if(recovery&&scan.observedAt-this.lastScan<1000)return;
    this.lastScan=scan.observedAt;
    if(!this.worker){
      const worker=this.worker=new Worker(new URL('./localization-worker.ts',import.meta.url));
      worker.on('error',error=>console.warn('LiDAR-Positionsabgleich:',error.message));
      worker.on('exit',()=>{
        if(this.worker!==worker)return;
        this.worker=null;
        this.workerRevision=null;
        this.pending=false;
      });
    }
    const generation=this.generation;
    const worker=this.worker;
    this.pending=true;
    return new Promise<void>(resolve=>{
      const onExit=()=>{worker.off('message',onMatch);resolve();};
      const onMatch=(hit:{pose:Pose;score:number}|null)=>{
        worker.off('exit',onExit);
        this.pending=false;
        const latest=this.history.at(-1)?.at;
        if(this.generation===generation&&latest!==undefined&&latest-scan.observedAt<=1500)
          this.applyCorrection(estimate,hit,scan.observedAt,latest,prior);
        resolve();
      };
      worker.once('exit',onExit);
      worker.once('message',onMatch);
      worker.postMessage({grid:this.workerRevision===map.id?undefined:map.grid,scan,estimate,recovery});
      this.workerRevision=map.id;
    });
  }

  private applyCorrection(estimate:Pose,hit:{pose:Pose;score:number}|null,observedAt:number,now:number,
    prior:LocalizationEstimator['candidate']) {
    if(!this.pose)return;
    if(!hit||hit.score<.72){this.candidate=null;return;}
    const offset={x:hit.pose.x-estimate.x,y:hit.pose.y-estimate.y,heading:wrap(hit.pose.heading-estimate.heading)};
    const large=Math.hypot(offset.x,offset.y)>.05||Math.abs(offset.heading)>.06;
    const agrees=prior&&observedAt-prior.at<=1500&&distance(prior.offset,offset)<.04&&
      Math.abs(wrap(prior.offset.heading-offset.heading))<.045;
    this.candidate={at:observedAt,offset,count:agrees?prior.count+1:1};
    if(this.candidate.count<(large?(Math.hypot(offset.x,offset.y)>.25?5:3):2))return;
    const seconds=Math.min(1,(observedAt-prior!.at)/1000);
    const length=Math.hypot(offset.x,offset.y);
    const gain=Math.min(.35,length>0?.10*seconds/length:.35);
    const turn=limit(.30*offset.heading,.15*seconds);
    const transform=(pose:Pose):Pose=>{
      const x=pose.x-estimate.x,y=pose.y-estimate.y;
      return {x:estimate.x+gain*offset.x+x*Math.cos(turn)-y*Math.sin(turn),
        y:estimate.y+gain*offset.y+x*Math.sin(turn)+y*Math.cos(turn),heading:wrap(pose.heading+turn)};
    };
    this.pose=transform(this.pose);
    this.history=this.history.map(frame=>({at:frame.at,pose:transform(frame.pose)}));
    this.lastFix=now;
  }
}
