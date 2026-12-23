import type {PowerSample} from './hardware.ts';
import {defaultCharging,type ChargingSettings} from './schema.ts';

export const batteryVoltageRange={empty:10.5,full:12.6};
export const voltageSampleInterval=10_000;
export const voltageHistoryWindow=60*60_000;
export const voltageForecastWindow=10*60_000;
export const voltageSampleGap=2.5*voltageSampleInterval;
export const voltageForecastSamples=24;

// Conservative display estimate for a 3S pack; the lower point leaves reserve.
// Terminal voltage under load is not a measurement of remaining capacity.
const chargeCurve=[
  [batteryVoltageRange.empty,0],[10.8,.10],[11.1,.25],[11.4,.45],
  [11.7,.65],[12,.80],[12.3,.92],[batteryVoltageRange.full,1]
] as const;

export function batteryCharge(voltage:number) {
  if(voltage<=batteryVoltageRange.empty) return 0;
  for(let i=1;i<chargeCurve.length;i++) {
    const [high,highCharge]=chargeCurve[i];
    if(voltage>high) continue;
    const [low,lowCharge]=chargeCurve[i-1];
    return lowCharge+(highCharge-lowCharge)*(voltage-low)/(high-low);
  }
  return 1;
}

export function smoothVoltage(samples:PowerSample[]) {
  let previous:PowerSample|undefined;
  return samples.map(sample=>{
    const elapsed=previous?sample.observedAt-previous.observedAt:Infinity;
    const voltage=previous&&elapsed<=voltageSampleGap
      ?previous.voltage+(sample.voltage-previous.voltage)*-Math.expm1(-elapsed/45_000)
      :sample.voltage;
    previous={...sample,voltage};
    return previous;
  });
}

function median(values:number[]) {
  const sorted=[...values].sort((a,b)=>a-b);
  return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
}

function voltageTrend(samples:PowerSample[],end:number) {
  const minutes=samples.map(sample=>(sample.observedAt-end)/60_000);
  // The median of pairwise slopes is insensitive to an isolated voltage spike.
  const slopes=samples.flatMap((sample,index)=>samples.slice(index+1).flatMap((next,offset)=>{
    const elapsed=minutes[index+offset+1]-minutes[index];
    return elapsed>0?[(next.voltage-sample.voltage)/elapsed]:[];
  }));
  const slope=slopes.length?median(slopes):0;
  const levels=samples.map((sample,index)=>sample.voltage-slope*minutes[index]);
  const level=median(levels);
  const noise=1.48*median(levels.map(value=>Math.abs(value-level)));
  const span=Math.abs(slope*minutes[0]);
  return {slope,level,noise,strength:span/(span+3*noise+.001)};
}

export function forecastVoltage(samples:PowerSample[],now=Date.now()) {
  const latest=samples.at(-1);
  if(!latest||now-latest.observedAt>voltageSampleGap) return null;
  if(samples.length<2) return null;
  const recent=samples.slice(-voltageForecastSamples);
  const gap=recent.findLastIndex((sample,index)=>index>0&&sample.observedAt-recent[index-1].observedAt>voltageSampleGap);
  const loadTolerance=Math.max(.05,Math.abs(latest.current)*.2);
  const loadChange=recent.findLastIndex(sample=>Math.abs(sample.current-latest.current)>loadTolerance);
  const run=recent.slice(Math.max(gap,loadChange)+1);
  const duration=latest.observedAt-run[0].observedAt;
  const evidence=Math.min(1,(run.length-1)/12,duration/120_000);
  const horizon=Math.min(voltageForecastWindow,Math.max(60_000,4*duration));
  const baseline=voltageTrend(run,latest.observedAt);
  const shortRun=run.slice(-8);
  const local=voltageTrend(shortRun,latest.observedAt);
  const localSlope=local.slope*local.strength*(.2+.8*evidence);
  const durableSlope=localSlope*baseline.slope>0?baseline.slope*baseline.strength*evidence:0;
  const typicalLevel=median(shortRun.map(sample=>sample.voltage));
  const targetLevel=typicalLevel+(local.level-typicalLevel)*local.strength;
  const startVoltage=smoothVoltage(samples).at(-1)!.voltage;
  const noise=Math.max(.003,local.noise,baseline.noise);
  const points=[];
  for(let elapsed=30_000;elapsed<=horizon;elapsed+=30_000) {
    const minutes=elapsed/60_000;
    const relaxation=-Math.expm1(-minutes/2);
    const voltage=startVoltage+(targetLevel-startVoltage)*relaxation
      +durableSlope*minutes+(localSlope-durableSlope)*2*relaxation;
    const margin=(2*noise+.025*(1-evidence))*Math.sqrt(minutes);
    points.push({voltage,low:voltage-margin,high:voltage+margin,observedAt:latest.observedAt+elapsed});
  }
  const end=points.at(-1)!;
  return {startVoltage,...end,points,sampleCount:run.length,provisional:evidence<1||baseline.strength<.5};
}

export function estimateVoltageRuntime(samples:PowerSample[],now=Date.now()) {
  const recent=samples.slice(-voltageForecastSamples);
  const latest=recent.at(-1);
  if(!latest||now-latest.observedAt>voltageSampleGap) return null;
  const gap=recent.findLastIndex((sample,index)=>index>0&&sample.observedAt-recent[index-1].observedAt>voltageSampleGap);
  const run=recent.slice(gap+1);
  const duration=(latest.observedAt-run[0].observedAt)/60_000;
  if(run.length<10||duration<2) return null;
  const trend=voltageTrend(run,latest.observedAt);
  const local=voltageTrend(run.slice(-8),latest.observedAt);
  if(trend.slope*duration>-.01||trend.strength<.65||local.slope>=0) return null;
  return Math.round(Math.max(0,(trend.level-batteryVoltageRange.empty)/-trend.slope));
}

export function hasChargingEvidence(sample:PowerSample,baseline:PowerSample|null,settings:ChargingSettings) {
  // Positive shunt current flows out of the pack.
  return sample.current<=-settings.netChargeAmps||!!baseline&&settings.detectUnderLoad&&
    baseline.current-sample.current>=settings.currentDropAmps&&sample.voltage-baseline.voltage>=settings.voltageRise;
}

export class DockContact {
  connected=false;
  private indirect=false;
  private last=0;
  private baseline:PowerSample|null=null;
  private settledSince=0;
  private pendingSince:number|null=null;
  private approachUntil:number|null=null;

  confirm(sample?:PowerSample,confirmedSince=sample?.observedAt??0) {
    this.indirect=false;
    if(this.connected) return false;
    this.connected=true;
    this.baseline=sample??null;
    this.settledSince=confirmedSince;
    this.pendingSince=null;
    return true;
  }

  update(sample:PowerSample|null,moving:boolean,settings:ChargingSettings=defaultCharging,allowIndirect=true,atKnownDock=false) {
    if(!allowIndirect&&this.indirect) {
      this.connected=false;
      this.indirect=false;
      this.baseline=null;
      this.pendingSince=null;
    }
    if(!sample||sample.voltage<=0||!Number.isFinite(sample.current)) {
      this.baseline=null;
      this.pendingSince=null;
      this.approachUntil=null;
      return false;
    }
    const {observedAt:now,current}=sample;
    if(now<=this.last) return false;
    if(now-this.last>2000) {
      this.baseline=null;
      this.pendingSince=null;
      this.approachUntil=null;
    }
    this.last=now;
    if(moving) {
      if(!this.connected) {
        this.approachUntil??=now+45_000;
        if(now>this.approachUntil||now-this.settledSince<settings.confirmSeconds*1000)this.baseline=null;
      }
      this.pendingSince=null;
      return false;
    }
    // Compare with the stationary load before driving, never with the
    // motor-induced dip. Require a tight dock pose for that comparison.
    if(this.approachUntil!==null&&(!atKnownDock||now>this.approachUntil)) {
      this.baseline=null;
      this.pendingSince=null;
      this.approachUntil=null;
    }
    const baseline=this.baseline;
    const confirmMs=settings.confirmSeconds*1000;
    const settled=baseline!==null&&now-this.settledSince>=confirmMs;
    const edge=this.connected
      ? current>=.02&&settled&&current-baseline.current>=(baseline.current<=-settings.netChargeAmps?.08:settings.currentDropAmps)
      : hasChargingEvidence(sample,allowIndirect&&settled?baseline:null,settings);
    if(edge) {
      this.pendingSince??=now;
      if(now-this.pendingSince<confirmMs) return false;
      if(!this.connected) {
        const confirmed=this.confirm(sample,this.pendingSince);
        this.approachUntil=null;
        this.indirect=current> -settings.netChargeAmps;
        return confirmed;
      }
      this.connected=false;
      this.indirect=false;
      this.baseline=null;
    }
    this.pendingSince=null;
    this.approachUntil=null;
    if(this.baseline===null||Math.abs(current-this.baseline.current)>Math.min(.10,settings.currentDropAmps/2)||
      Math.abs(sample.voltage-this.baseline.voltage)>Math.min(.05,settings.voltageRise/2)) {
      this.baseline=sample;
      this.settledSince=now;
    }
    return false;
  }
}

export class VoltageChargingEstimate {
  private samples:PowerSample[]=[];
  private settleUntil=0;
  private detectedUntil=0;

  update(sample:PowerSample|null,moving:boolean) {
    if(!sample||sample.voltage<=0||moving) {
      this.samples=[];
      this.detectedUntil=0;
      if(moving&&sample) this.settleUntil=sample.observedAt+12_000;
      return;
    }
    const now=sample.observedAt;
    if(now<this.settleUntil) return;
    const previous=this.samples.at(-1);
    if(previous&&now-previous.observedAt<1000) return;
    if(previous&&now-previous.observedAt>3500) {
      this.samples=[];
      this.detectedUntil=0;
    }
    this.samples=[...this.samples.filter(reading=>now-reading.observedAt<=20_000),sample];
    if(this.samples.length<10||now-this.samples[0].observedAt<12_000) return;
    const baseline=voltageTrend(this.samples,now);
    const middle=Math.floor(this.samples.length/2);
    const early=voltageTrend(this.samples.slice(0,middle+1),now);
    const recent=voltageTrend(this.samples.slice(middle),now);
    if(baseline.slope<-.05&&recent.slope<-.05) this.detectedUntil=0;
    if(early.slope>.03&&recent.slope>.03&&baseline.slope*(now-this.samples[0].observedAt)/60_000>=.018&&baseline.strength>=.7) {
      this.detectedUntil=now+15_000;
    }
  }

  detected(now=Date.now()) {
    return now<this.detectedUntil;
  }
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
      const voltageSmoothing=sample.voltage<this.voltage?8:30;
      this.voltage+=(sample.voltage-this.voltage)*-Math.expm1(-seconds/voltageSmoothing);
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
