import {driveSpeeds,pivotWheelDuty} from '../drive-speed.ts';
import type {ImuSample,ScanSample,WheelSample} from './hardware.ts';
import {scanObstruction} from './navigation.ts';
import {clearance,inChassis,lidarBehindAxle} from './chassis.ts';

export type Gesture='nod'|'shake'|'look-left'|'look-right';

const targets:Record<Gesture,number[]>={
  nod:[.018,0,.018,0],
  shake:[.12,-.12,.12,0],
  'look-left':[.62],
  'look-right':[-.62]
};
const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));

export class GestureMotion {
  private step=0;
  private deadline=0;
  private settleUntil=0;
  private yaw=0;
  private peakYaw=0;
  private peakDistance=0;
  private readonly origin;
  private readonly bias;
  private previous;
  private wheelTime;
  private wheelDistance=0;
  private speed=0;
  private readonly straight;
  private readonly kind:Gesture;

  constructor(kind:Gesture,wheels:WheelSample,imu:ImuSample,bias:number|null) {
    this.kind=kind;
    this.origin=wheels.pose!;
    this.previous=imu;
    this.wheelTime=wheels.observedAt;
    this.bias=bias??imu.yawRate;
    this.straight=kind==='nod';
  }

  update(wheels:WheelSample,imu:ImuSample,scan:ScanSample|null,now:number) {
    const pose=wheels.pose!;
    if(pose.segment!==this.origin.segment)throw Error('Radodometrie wurde zurückgesetzt.');
    if(imu.observedAt>this.previous.observedAt){
      const dt=(imu.observedAt-this.previous.observedAt)/1000;
      if(dt>.25)throw Error('Gyro-Messung unterbrochen.');
      this.yaw+=dt*((imu.yawRate+this.previous.yawRate)/2-this.bias);
      this.previous=imu;
    }
    const dx=pose.x-this.origin.x,dy=pose.y-this.origin.y;
    const distance=dx*Math.cos(this.origin.yaw)+dy*Math.sin(this.origin.yaw);
    const heading=wrap(pose.yaw-this.origin.yaw);
    if(wheels.observedAt>this.wheelTime){
      this.speed=(distance-this.wheelDistance)*1000/(wheels.observedAt-this.wheelTime);
      this.wheelTime=wheels.observedAt;
      this.wheelDistance=distance;
    }
    this.peakYaw=Math.max(this.peakYaw,Math.abs(this.yaw));
    this.peakDistance=Math.max(this.peakDistance,Math.hypot(dx,dy));
    const yawLimit=this.straight?.20:this.kind==='shake'?.29:.85;
    if(this.peakDistance>(this.straight?.055:.045)||this.peakYaw>yawLimit||Math.abs(heading)>yawLimit)
      throw Error('Bewegungsgrenze erreicht.');

    if(now<this.settleUntil||this.settleUntil&&!wheels.motorDuty?.every(duty=>duty===0))return {duty:[0,0]} as const;
    this.settleUntil=0;
    const target=targets[this.kind][this.step];
    if(target===undefined){
      if(this.straight&&this.peakDistance<.01)throw Error('Radodometrie hat keine ausreichende Vorwärtsbewegung gemessen.');
      if(!this.straight&&this.peakYaw<(this.kind==='shake'?.055:.40))throw Error('Gyro hat keine ausreichende Drehung gemessen.');
      if(Math.abs(targets[this.kind].at(-1)!-(this.straight?distance:heading))>(this.straight?.015:.13))
        throw Error('Endposition nach dem Abbremsen nicht erreicht.');
      return {result:{status:'completed',gesture:this.kind,distanceCm:Math.round(distance*1000)/10,
        peakDistanceCm:Math.round(this.peakDistance*1000)/10,gyroDegrees:Math.round(this.yaw*180/Math.PI),
        peakGyroDegrees:Math.round(this.peakYaw*180/Math.PI)}};
    }

    const error=target-(this.straight?distance:heading);
    const yawCoast=Math.max(-.15,Math.min(.15,(imu.yawRate-this.bias)*.13));
    const coast=this.straight?this.speed*.10:yawCoast;
    const tolerance=this.straight?.004:.035;
    if(Math.abs(error)<=tolerance||
        (Math.sign(error)===Math.sign(coast)&&Math.abs(error)<=Math.abs(coast)+tolerance)){
      this.step++;
      this.deadline=0;
      this.settleUntil=now+(this.straight?105:170);
      return {duty:[0,0]} as const;
    }
    this.deadline||=now+(this.kind.startsWith('look')?1750:800);
    if(now>=this.deadline)throw Error('Bewegungsziel nicht rechtzeitig erreicht.');
    const direction=error>0?1:-1;
    const sweep=[0,.5,1].map(fraction=>{
      const angle=direction*fraction*.25;
      return {cos:Math.cos(angle),sin:Math.sin(angle),shift:direction*fraction*.028};
    });
    const fault=scan&&scanObstruction(scan,this.straight?null:direction*.25,driveSpeeds.slow.maxDuty,direction,(x,y)=>
      sweep.some(({cos,sin,shift})=>this.straight
        ?inChassis(x-shift,y,clearance)
        :inChassis((x-lidarBehindAxle)*cos+y*sin+lidarBehindAxle,-(x-lidarBehindAxle)*sin+y*cos,clearance)));
    if(fault)throw Error(fault);
    return {duty:this.straight?[direction*driveSpeeds.slow.maxDuty,direction*driveSpeeds.slow.maxDuty]:
      pivotWheelDuty(direction,this.kind==='shake'?driveSpeeds.slow.pivotDuty:driveSpeeds.normal.pivotDuty)};
  }
}
