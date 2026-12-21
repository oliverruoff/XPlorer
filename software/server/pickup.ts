import type {ImuSample} from './hardware.ts';

type Acceleration=Pick<ImuSample,'ax'|'ay'|'az'>;

export class PickupReaction {
  private lastSampleAt=0;
  private rest: Acceleration|null=null;
  private levelSince: number|null=null;
  private risingAt: number|null=null;
  private tiltedSince: number|null=null;
  private armed=false;
  private lastPickupAt=-Infinity;
  private readonly calibratedRest?:[number,number,number];

  constructor(calibratedRest?:[number,number,number]) {
    this.calibratedRest=calibratedRest;
  }

  update(sample:ImuSample|null,parked:boolean,now=Date.now()) {
    if(!parked||!sample||now-sample.observedAt>600||sample.observedAt>now) {
      this.lastSampleAt=0;
      this.rest=null;
      this.reset();
      return;
    }
    const t=sample.observedAt;
    if(t===this.lastSampleAt)return;
    if(t<this.lastSampleAt||t-this.lastSampleAt>1250) {
      this.rest=null;
      this.reset();
    }
    this.lastSampleAt=t;
    const magnitude=Math.hypot(sample.ax,sample.ay,sample.az);
    if(magnitude<1)return;
    if(!this.rest&&this.calibratedRest) {
      const [ax,ay,az]=this.calibratedRest;
      if(Math.hypot(ax,ay,az)>1)this.rest={ax,ay,az};
    }
    if(!this.rest&&magnitude>=7&&magnitude<=13&&Math.abs(sample.yawRate)<.15)this.rest=sample;
    if(!this.rest)return;

    const restMagnitude=Math.hypot(this.rest.ax,this.rest.ay,this.rest.az);
    const quiet=Math.abs(magnitude-restMagnitude)<.55&&Math.abs(sample.yawRate)<.15;
    const alignment=(sample.ax*this.rest.ax+sample.ay*this.rest.ay+sample.az*this.rest.az)/(magnitude*restMagnitude);
    if(!this.armed) {
      // Require a return to the original resting angle before reacting again.
      this.levelSince=quiet&&alignment>.996?this.levelSince??t:null;
      this.armed=this.levelSince!==null&&t-this.levelSince>=800&&t-this.lastPickupAt>=2000;
      return;
    }

    if(magnitude-restMagnitude>1.0&&alignment>.9)this.risingAt=t;
    // A held tilt can confirm a pickup even when polling misses the brief impulse.
    const recentImpulse=this.risingAt!==null&&t-this.risingAt<=1200;
    const tilted=alignment<(recentImpulse ? .985 : .966);
    this.tiltedSince=tilted?this.tiltedSince??t:null;
    if(this.tiltedSince===null||t-this.tiltedSince<(recentImpulse ? 200 : 400))return;

    const repeated=t-this.lastPickupAt<15000;
    this.lastPickupAt=t;
    this.reset();
    const choice=Math.random();
    const annoyedChance=repeated ? .6 : .1;
    return choice<annoyedChance?'annoyed':choice<.8?'happy':'surprised';
  }

  private reset() {
    this.armed=false;
    this.levelSince=null;
    this.risingAt=null;
    this.tiltedSince=null;
  }
}
