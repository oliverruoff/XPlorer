import type {Pose} from './schema.ts';
import type {ScanSample} from './hardware.ts';

const wrap=(a:number)=>Math.atan2(Math.sin(a),Math.cos(a));
type Frame={scan:number;wheel:number;estimate:Pose;offset:Pose};

// Compare corrections, not absolute poses: the chassis moves between scans.
export class RollingFix {
  private prior:Frame|null=null;
  private wheel?:{stamp:number;pose:Pose};
  private waiting?:ScanSample;
  reset(){this.prior=null;this.wheel=undefined;this.waiting=undefined;}

  // Align a scan to two bracketing odometry reports. Never extrapolate, or
  // interpolate through a pivot, a long gap or an implausible displacement.
  moving(scan:ScanSample,stamp:number,pose:Pose,match:(s:ScanSample,p:Pose)=>{pose:Pose;score:number}|null){
    const previous=this.wheel;
    this.wheel={stamp,pose};
    const frame=scan.observedAt<=stamp?scan:this.waiting;
    this.waiting=scan.observedAt>stamp?scan:undefined;
    if(!frame||frame.observedAt>stamp||frame.observedAt===this.prior?.scan)return null;
    let at=pose;
    if(stamp-frame.observedAt>20){
      if(!previous||previous.stamp>frame.observedAt||stamp-previous.stamp>150)return null;
      const dx=pose.x-previous.pose.x,dy=pose.y-previous.pose.y,dh=wrap(pose.heading-previous.pose.heading);
      if(Math.hypot(dx,dy)>.05||Math.abs(dh)>.015)return null;
      const f=(stamp-frame.observedAt)/(stamp-previous.stamp);
      at={x:pose.x-f*dx,y:pose.y-f*dy,heading:wrap(pose.heading-f*dh)};
    }
    const fix=this.sample(frame.observedAt,stamp,at,()=>match(frame,at),at!==pose);
    if(!fix)return null;
    return {x:pose.x+fix.x-at.x,y:pose.y+fix.y-at.y,heading:wrap(pose.heading+fix.heading-at.heading)};
  }
  sample(scan:number,wheel:number,estimate:Pose,match:()=>{pose:Pose;score:number}|null,interpolated=false){
    const prev=this.prior;
    // The bridge updates the two sensors independently. A half-updated pair
    // cannot confirm a correction and must not discard the last complete pair.
    if(prev&&scan>=prev.scan&&wheel>=prev.wheel&&(scan===prev.scan||wheel===prev.wheel))return null;
    this.prior=null;
    if(!interpolated&&!(Math.abs(scan-wheel)<=20))return null;
    const hit=match();
    if(!hit||!(hit.score>=.72))return null;
    const offset={x:hit.pose.x-estimate.x,y:hit.pose.y-estimate.y,heading:wrap(hit.pose.heading-estimate.heading)};
    if(!(Math.hypot(offset.x,offset.y)<=.025&&Math.abs(offset.heading)<=.025))return null;
    this.prior={scan,wheel,estimate,offset};
    if(!prev||scan<=prev.scan||wheel<=prev.wheel||scan-prev.scan>150||wheel-prev.wheel>150)return null;
    const travel=Math.hypot(estimate.x-prev.estimate.x,estimate.y-prev.estimate.y);
    // At 10 Hz the gentlest calibrated forward arc turns about 0.016 rad.
    if(travel<.005||travel>.05||Math.abs(wrap(estimate.heading-prev.estimate.heading))>.018)return null;
    if(Math.hypot(offset.x-prev.offset.x,offset.y-prev.offset.y)>.015||Math.abs(offset.heading-prev.offset.heading)>.015)return null;
    return {x:estimate.x+(offset.x+prev.offset.x)/2,y:estimate.y+(offset.y+prev.offset.y)/2,
      heading:wrap(estimate.heading+(offset.heading+prev.offset.heading)/2)};
  }
}
