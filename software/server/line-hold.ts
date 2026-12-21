import type {WheelSample} from './hardware.ts';

// Protocol 3 already closes the speed loop on each motor. Trim only the
// leading side; changing the speed preset must not reset the line.
export class LineHold {
  private anchor?:NonNullable<WheelSample['pose']>;
  private direction=0;
  private previousYaw=0;
  private stamp=0;
  private rate=0;

  update(left:number,right:number,w:WheelSample|null|undefined,now:number):[number,number] {
    if(!left||left!==right||!w?.velocityMode){
      this.anchor=undefined;
      return [left,right];
    }
    const p=w.pose,dir=Math.sign(left);
    if(!p?.calibrated||now-w.observedAt>180||now<w.observedAt||!w.curveReady)return [0,0];
    if(!this.anchor||dir!==this.direction){
      this.anchor=p;
      this.direction=dir;
      this.previousYaw=p.yaw;
      this.stamp=w.observedAt;
      this.rate=0;
    }
    const a=this.anchor;
    if(p.segment!==a.segment||w.observedAt<this.stamp)return [0,0];
    const elapsed=(w.observedAt-this.stamp)/1000;
    if(elapsed>=.04){
      const delta=p.yaw-this.previousYaw;
      this.rate=elapsed>.2?0:.65*Math.atan2(Math.sin(delta),Math.cos(delta))/elapsed+.35*this.rate;
      this.previousYaw=p.yaw;
      this.stamp=w.observedAt;
    }
    const lateral=(p.y-a.y)*Math.cos(a.yaw)-(p.x-a.x)*Math.sin(a.yaw);
    const yaw=Math.atan2(Math.sin(p.yaw-a.yaw),Math.cos(p.yaw-a.yaw));
    // Anticipate the lag of the wheel PI loop so correction backs off before
    // crossing the desired heading. Lateral error has the same sign in reverse.
    const error=dir*(yaw+.32*this.rate)+Math.atan2(lateral,.32);
    const speed=Math.abs(left);
    const trim=Math.round(Math.min(speed*.25,1.8*speed*Math.abs(error)));
    return error>0?[left,dir*(speed-trim)]:[dir*(speed-trim),right];
  }
}
