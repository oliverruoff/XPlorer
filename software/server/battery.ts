import type {PowerSample} from './hardware.ts';

export const batteryCharge=(voltage:number)=>Math.max(0,Math.min(1,(voltage-9.9)/(12.6-9.9)));

export class BatteryEstimate {
  private voltage=0;
  private current=0;
  private first=0;
  private last=0;
  private displayed:number|null=null;

  update(sample:PowerSample) {
    if(sample.voltage<=0||sample.observedAt<=this.last) return;
    const seconds=(sample.observedAt-this.last)/1000;
    this.last=sample.observedAt;
    if(seconds>5) {
      this.first=this.last;
      this.voltage=sample.voltage;
      this.current=sample.current;
      this.displayed=null;
    } else {
      this.voltage+=(sample.voltage-this.voltage)*-Math.expm1(-seconds/20);
      this.current+=(sample.current-this.current)*-Math.expm1(-seconds/45);
    }
    const percent=batteryCharge(this.voltage)*100;
    if(this.displayed===null||Math.abs(percent-this.displayed)>=.8) this.displayed=Math.round(percent);
  }

  reading(capacityAh:number|null,now=Date.now()) {
    if(!this.last||now-this.last>=1500) return null;
    const current=this.current;
    const remainingMinutes=capacityAh&&current>=.03&&this.last-this.first>=5000
      ? Math.round((batteryCharge(this.voltage)*capacityAh/current*60)/5)*5
      : null;
    return {percent:this.displayed,dischargeAmps:current>=.03?current:null,remainingMinutes};
  }
}
