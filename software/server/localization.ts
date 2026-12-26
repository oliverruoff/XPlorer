import {Worker} from 'node:worker_threads';
import {lidarBehindAxle} from './chassis.ts';
import {odometryFault,type ImuSample,type ScanSample,type WheelSample} from './hardware.ts';
import type {Pose,Revision} from './schema.ts';

const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const sinc=(angle:number)=>Math.abs(angle)<1e-6?1:Math.sin(angle)/angle;
const distance=(a:Pose,b:Pose)=>Math.hypot(a.x-b.x,a.y-b.y);

// Only feed scans after the drive has acknowledged stop and the wheels are still.
export class StationaryRecovery {
  private worker:Worker|null=null;
  private previous:Pose|null=null;
  private confirmed:Pose|null=null;
  private last=-Infinity;
  private busy=false;
  private parked?:WheelSample;

  reset(){
    if(this.worker)void this.worker.terminate();
    this.worker=null;
    this.previous=this.confirmed=null;
    this.parked=undefined;
    this.last=-Infinity;
    this.busy=false;
  }

  check(map:Revision,w:WheelSample,s:ScanSample,now:number):Pose|null {
    const p=this.parked;
    if(odometryFault(w,now)||!w.motorDuty?.every(d=>d===0)||s.yaw===null||
       s.observedAt>now||now-s.observedAt>=300||
       p&&(w.left!==p.left||w.right!==p.right||w.pose?.segment!==p.pose?.segment)){
      this.reset();
      return null;
    }
    if(this.last!==-Infinity&&now-this.last>3500)this.reset();
    this.parked=w;
    if(this.confirmed)return this.confirmed;
    if(this.busy||s.observedAt<=this.last)return null;
    const first=!this.worker;
    const worker=this.worker??=new Worker(new URL('./localization-worker.ts',import.meta.url));
    if(first){
      worker.on('error',error=>console.warn('Navigation: Standortsuche',error.message));
      worker.on('exit',()=>{if(this.worker===worker)this.reset();});
    }
    this.last=s.observedAt;
    this.busy=true;
    worker.once('message',({hit,global})=>{
      if(this.worker!==worker)return;
      this.busy=false;
      const prior=this.previous;
      const pose:Pose|null=global&&hit?.score>=.68?hit.pose:null;
      this.previous=pose;
      if(pose&&prior&&distance(prior,pose)<=.15&&Math.abs(wrap(prior.heading-pose.heading))<=.13)
        this.confirmed=pose;
    });
    worker.postMessage({grid:first?map.grid:undefined,scan:s,recovery:true});
    return null;
  }
}

export class LocalizationEstimator {
  pose:Pose|null=null;
  revision:string|null=null;
  lastFix:number|null=null;
  imuUsed=false;
  mode(now:number) {
    if(!this.pose)return 'uninitialized';
    if(this.globalCandidate&&now-this.globalCandidate.at<=3500)return 'recovering';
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
  private lastGlobal=-Infinity;
  private globalCandidate:{at:number;estimate:Pose;fix:Pose}|null=null;
  jumps=0;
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
    this.globalCandidate=null;
    this.lastGlobal=now;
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
    this.globalCandidate=null;
    this.waitingScan=null;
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
    // Keep global recovery available even on the final approach.
    const recovering=this.globalCandidate!==null||now-(this.lastFix??0)>1000;
    const recovery=scan.observedAt-this.lastGlobal>=(recovering?500:2500);
    if(this.globalCandidate&&!recovery)return;
    if(recovery)this.lastGlobal=scan.observedAt;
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
      const onMatch=({hit,global}:{hit:{pose:Pose;score:number}|null;global:boolean})=>{
        worker.off('exit',onExit);
        this.pending=false;
        const latest=this.history.at(-1)?.at;
        if(this.generation===generation&&latest!==undefined&&latest-scan.observedAt<=1500)
          this.applyCorrection(estimate,hit,scan.observedAt,latest,prior,global);
        resolve();
      };
      worker.once('exit',onExit);
      worker.once('message',onMatch);
      const nearDock=recovery&&map.annotations.some(a=>a.kind==='dock'&&a.finalApproach&&distance(a.approach,estimate)<1.5);
      worker.postMessage({grid:this.workerRevision===map.id?undefined:map.grid,scan,estimate,recovery,nearDock});
      this.workerRevision=map.id;
    });
  }

  private applyCorrection(estimate:Pose,hit:{pose:Pose;score:number}|null,observedAt:number,now:number,
    prior:LocalizationEstimator['candidate'],global:boolean) {
    if(!this.pose)return;
    if(!hit||hit.score<(global?.68:.72)){
      this.candidate=null;
      if(this.globalCandidate&&observedAt-this.globalCandidate.at>3500)this.globalCandidate=null;
      return;
    }
    const offset={x:hit.pose.x-estimate.x,y:hit.pose.y-estimate.y,heading:wrap(hit.pose.heading-estimate.heading)};
    const large=distance(hit.pose,estimate)>.12||Math.abs(offset.heading)>.15;
    if(global&&large){
      const preceding=this.globalCandidate;
      this.globalCandidate={at:observedAt,estimate,fix:hit.pose};
      this.candidate=null;
      if(!preceding||observedAt-preceding.at>3500)return;
      // Compare independent scans in the same frame, including motion since the first scan.
      const angle=wrap(preceding.fix.heading-preceding.estimate.heading);
      const dx=estimate.x-preceding.estimate.x,dy=estimate.y-preceding.estimate.y;
      const predicted={x:preceding.fix.x+dx*Math.cos(angle)-dy*Math.sin(angle),
        y:preceding.fix.y+dx*Math.sin(angle)+dy*Math.cos(angle),heading:wrap(estimate.heading+angle)};
      if(distance(predicted,hit.pose)>.15||Math.abs(wrap(predicted.heading-hit.pose.heading))>.13)return;
      this.jumps++;
    }else{
      if(!global&&this.globalCandidate&&observedAt-this.globalCandidate.at<=3500)return;
      this.globalCandidate=null;
      const agrees=prior&&observedAt-prior.at<=1500&&distance(prior.offset,offset)<.04&&
        Math.abs(wrap(prior.offset.heading-offset.heading))<.045;
      this.candidate={at:observedAt,offset,count:agrees?prior.count+1:1};
      if(this.candidate.count<(large?3:2))return;
      if(large)this.jumps++;
    }
    this.globalCandidate=null;
    this.candidate=null;
    const turn=offset.heading;
    const transform=(pose:Pose):Pose=>{
      const x=pose.x-estimate.x,y=pose.y-estimate.y;
      return {x:hit.pose.x+x*Math.cos(turn)-y*Math.sin(turn),
        y:hit.pose.y+x*Math.sin(turn)+y*Math.cos(turn),heading:wrap(pose.heading+turn)};
    };
    this.pose=transform(this.pose);
    this.history=this.history.map(frame=>({at:frame.at,pose:transform(frame.pose)}));
    this.lastFix=now;
  }
}
