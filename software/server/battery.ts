import type {PowerSample} from './hardware.ts';

export const batteryVoltageRange={empty:9.9,full:12.6};
export const voltageSampleInterval=10_000;
export const voltageHistoryWindow=60*60_000;
export const voltageForecastWindow=10*60_000;

export const batteryCharge=(voltage:number)=>{
  const {empty,full}=batteryVoltageRange;
  return Math.max(0,Math.min(1,(voltage-empty)/(full-empty)));
};

export function forecastVoltage(samples:PowerSample[],now=Date.now()) {
  const latest=samples.at(-1);
  if(!latest||now-latest.observedAt>2.5*voltageSampleInterval) return null;
  const recent=samples.filter(sample=>sample.observedAt>=latest.observedAt-voltageForecastWindow);
  const gap=recent.findLastIndex((sample,index)=>index>0&&sample.observedAt-recent[index-1].observedAt>2.5*voltageSampleInterval);
  const run=gap<0?recent:recent.slice(gap);
  const duration=(latest.observedAt-run[0].observedAt)/60_000;
  if(duration<5) return null;
  const currents=run.map(sample=>sample.current);
  const meanCurrent=currents.reduce((sum,current)=>sum+current,0)/run.length;
  if(Math.max(...currents)-Math.min(...currents)>Math.max(.05,Math.abs(meanCurrent)*.2)) return null;

  const minutes=run.map(sample=>(sample.observedAt-latest.observedAt)/60_000);
  const meanTime=minutes.reduce((sum,time)=>sum+time,0)/run.length;
  const meanVoltage=run.reduce((sum,sample)=>sum+sample.voltage,0)/run.length;
  let xx=0,xy=0,yy=0;
  run.forEach((sample,index)=>{
    const x=minutes[index]-meanTime,y=sample.voltage-meanVoltage;
    xx+=x*x;
    xy+=x*y;
    yy+=y*y;
  });
  const slope=xy/xx;
  if(Math.abs(slope)*duration<.015||xy*xy<.55*xx*yy) return null;
  const startVoltage=meanVoltage-slope*meanTime;
  const voltage=startVoltage+slope*voltageForecastWindow/60_000;
  const {empty,full}=batteryVoltageRange;
  if(startVoltage<=empty||startVoltage>=full) return null;
  const endVoltage=Math.max(empty,Math.min(full,voltage));
  return {startVoltage,voltage:endVoltage,observedAt:latest.observedAt+60_000*(endVoltage-startVoltage)/slope};
}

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
