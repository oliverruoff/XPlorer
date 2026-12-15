import type {Pose} from './schema.ts';

const wrap=(a:number)=>Math.atan2(Math.sin(a),Math.cos(a));
type Frame={scan:number;wheel:number;estimate:Pose;offset:Pose};

// Compare corrections, not absolute poses: the chassis moves between scans.
export class RollingFix {
  private prior:Frame|null=null;
  reset(){this.prior=null;}
  sample(scan:number,wheel:number,estimate:Pose,match:()=>{pose:Pose;score:number}|null){
    const prev=this.prior;
    if(prev&&scan===prev.scan&&wheel===prev.wheel)return null;
    this.reset();
    if(!(Math.abs(scan-wheel)<=20))return null;
    const hit=match();
    if(!hit||!(hit.score>=.72))return null;
    const offset={x:hit.pose.x-estimate.x,y:hit.pose.y-estimate.y,heading:wrap(hit.pose.heading-estimate.heading)};
    if(!(Math.hypot(offset.x,offset.y)<=.025&&Math.abs(offset.heading)<=.025))return null;
    this.prior={scan,wheel,estimate,offset};
    if(!prev||scan<=prev.scan||wheel<=prev.wheel||scan-prev.scan>150||wheel-prev.wheel>150)return null;
    const travel=Math.hypot(estimate.x-prev.estimate.x,estimate.y-prev.estimate.y);
    if(travel<.005||travel>.05||Math.abs(wrap(estimate.heading-prev.estimate.heading))>.015)return null;
    if(Math.hypot(offset.x-prev.offset.x,offset.y-prev.offset.y)>.015||Math.abs(offset.heading-prev.offset.heading)>.015)return null;
    return {x:estimate.x+(offset.x+prev.offset.x)/2,y:estimate.y+(offset.y+prev.offset.y)/2,
      heading:wrap(estimate.heading+(offset.heading+prev.offset.heading)/2)};
  }
}
