import type {PowerSample} from './hardware.ts';

export const batteryVoltageRange={empty:9.9,full:12.6};
export const voltageSampleInterval=10_000;
export const voltageHistoryWindow=60*60_000;
export const voltageForecastWindow=10*60_000;
export const voltageSampleGap=2.5*voltageSampleInterval;
export const voltageForecastSamples=24;

export const batteryCharge=(voltage:number)=>{
  const {empty,full}=batteryVoltageRange;
  return Math.max(0,Math.min(1,(voltage-empty)/(full-empty)));
};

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
