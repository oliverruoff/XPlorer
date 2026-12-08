import {useEffect,useMemo,useRef,useState} from 'react';
import {batteryCharge,voltageForecastWindow,voltageHistoryWindow,voltageSampleInterval} from '../server/battery.ts';
import type {forecastVoltage} from '../server/battery.ts';
import type {PowerSample} from '../server/hardware.ts';

type History={
  samples:PowerSample[];
  range:{empty:number;full:number};
  forecast:ReturnType<typeof forecastVoltage>;
};
const formatVoltage=(voltage:number)=>voltage.toFixed(2)+' V';
const formatCharge=(voltage:number)=>Math.round(batteryCharge(voltage)*100)+'%';
const clock=(time:number)=>new Date(time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
const sampleGap=2.5*voltageSampleInterval;
const smoothingTime=45_000;

function smoothVoltage(samples:PowerSample[]) {
  let previous:PowerSample|undefined;
  return samples.map(sample=>{
    const elapsed=previous?sample.observedAt-previous.observedAt:Infinity;
    const voltage=previous&&elapsed<=sampleGap
      ?previous.voltage+(sample.voltage-previous.voltage)*-Math.expm1(-elapsed/smoothingTime)
      :sample.voltage;
    previous={...sample,voltage};
    return previous;
  });
}

export function VoltageChart({load,connected}:{load:()=>Promise<History>;connected:boolean}) {
  const [history,setHistory]=useState<History|null>(null);
  const [error,setError]=useState(false);
  useEffect(()=>{
    if(!connected) return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data=await load();
        if(active) {setHistory(data);setError(false);}
      } catch {
        if(active) setError(true);
      }
      if(active) timer=setTimeout(()=>void refresh(),voltageSampleInterval);
    }
    void refresh();
    return ()=>{active=false;clearTimeout(timer);};
  },[connected,load]);

  const samples=useMemo(()=>smoothVoltage(history?.samples??[]),[history]);
  const latest=samples.at(-1);
  const trend=connected&&!error?history?.forecast:null;
  const recentGap=samples.findLastIndex((sample,index)=>index>0&&sample.observedAt-samples[index-1].observedAt>sampleGap);
  const recentStart=samples[Math.max(0,recentGap)];
  const canProjectLevel=connected&&!error&&latest&&recentStart&&Date.now()-latest.observedAt<=sampleGap&&
    latest.observedAt-recentStart.observedAt>=5*60_000;
  const prediction=trend??(canProjectLevel?{
    startVoltage:latest.voltage,voltage:latest.voltage,observedAt:latest.observedAt+voltageForecastWindow
  }:null);
  return <section className="workspace voltage-chart">
    <h2>Battery voltage and charge</h2>
    {!connected||error?<p role="status">Voltage updates unavailable.</p>:!latest&&<p role="status">Waiting for voltage measurements.</p>}
    {latest&&history&&<>
      <p className="voltage-summary">
        <span><strong className="battery-voltage-series">{formatVoltage(latest.voltage)}</strong> smoothed voltage</span>
        <span><strong className="battery-charge-series">{formatCharge(latest.voltage)}</strong> estimated charge</span>
        {prediction&&<span>{trend?'Projected':'If steady'} at {clock(prediction.observedAt)} <strong>{formatVoltage(prediction.voltage)} · {formatCharge(prediction.voltage)}</strong></span>}
      </p>
      <VoltagePlot samples={samples} forecast={prediction??null}/>
      <p className="muted">{trend?'Dashed lines project the recent trend up to 10 minutes under similar load.':prediction?
        'No clear trend. The dashed lines show where voltage and charge would be if they stayed at the current level.':
        'A forecast needs at least five minutes of continuous recent measurements.'}</p>
    </>}
    {history&&<details>
      <summary>How the battery percentage is calculated</summary>
      <p>The dashboard scales pack voltage linearly from <strong>{formatVoltage(history.range.empty)} at 0%</strong> to <strong>{formatVoltage(history.range.full)} at 100%</strong>.
        Load and cell imbalance affect the reading. The INA226 measures total pack voltage. The actual BMS cutoff and individual cell-group voltages are unverified.</p>
    </details>}
  </section>;
}

function VoltagePlot({samples,forecast}:{samples:PowerSample[];forecast:History['forecast']}) {
  const ref=useRef<SVGSVGElement>(null);
  const [width,setWidth]=useState(492);
  useEffect(()=>{
    const element=ref.current;
    if(!element) return;
    const observer=new ResizeObserver(([entry])=>setWidth(Math.max(320,Math.round(entry.contentRect.width))));
    observer.observe(element);
    return ()=>observer.disconnect();
  },[]);
  const latest=samples.at(-1)!;
  const start=Math.max(samples[0].observedAt,latest.observedAt-voltageHistoryWindow);
  const end=latest.observedAt+(forecast?voltageForecastWindow:0);
  const duration=Math.max(voltageSampleInterval,end-start);
  const left=58,right=width-53,top=25,height=153;
  const x=(time:number)=>left+(right-left)*(time-start)/duration;
  const latestX=x(latest.observedAt);
  const levels=samples.map(sample=>sample.voltage);
  if(forecast) levels.push(forecast.voltage);
  const low=Math.floor((Math.min(...levels)-.015)*20)/20;
  const high=Math.ceil((Math.max(...levels)+.015)*20)/20;
  const voltageY=(voltage:number)=>top+height*(high-voltage)/(high-low);
  const chargeY=(voltage:number)=>top+height*(1-batteryCharge(voltage));
  const series=[
    {className:'battery-voltage-series',y:voltageY},
    {className:'battery-charge-series',y:chargeY}
  ];
  return <svg ref={ref} viewBox={`0 0 ${width} 222`} role="img"
    aria-label="Overlaid battery voltage and estimated charge over time, with voltage on the left axis and percent on the right axis">
    {forecast&&<rect x={latestX} y={top} width={right-latestX} height={height} fill="var(--well)"/>}
    <text className="battery-voltage-series" x={left-8} y="14" textAnchor="end">Volt</text>
    <text className="battery-charge-series" x={right+8} y="14">Charge</text>
    {[0,.25,.5,.75,1].map(fraction=>{
      const y=top+height*fraction;
      return <g key={fraction}>
        <line x1={left} x2={right} y1={y} y2={y} stroke="var(--line)"/>
        <text className="battery-voltage-series" x={left-8} y={y+4} textAnchor="end">{formatVoltage(high-(high-low)*fraction)}</text>
        <text className="battery-charge-series" x={right+8} y={y+4}>{Math.round(100*(1-fraction))}%</text>
      </g>;
    })}
    {series.map(({className,y})=>{
      const path=samples.map((sample,index)=>{
        const previous=samples[index-1];
        const command=!previous||sample.observedAt-previous.observedAt>sampleGap?'M':'L';
        return command+x(sample.observedAt).toFixed(2)+','+y(sample.voltage).toFixed(2);
      }).join(' ');
      return <g key={className} className={className}>
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"/>
        <circle cx={latestX} cy={y(latest.voltage)} r="3" fill="currentColor"/>
        {forecast&&<line x1={latestX} y1={y(latest.voltage)} x2={x(forecast.observedAt)}
          y2={y(forecast.voltage)} stroke="currentColor" strokeDasharray="5 4" strokeWidth="2"/>}
      </g>;
    })}
    {forecast&&<line x1={latestX} x2={latestX} y1={top} y2={top+height} stroke="var(--muted)" strokeDasharray="2 4"/>}
    <text x={left} y="198">{clock(start)}</text>
    {forecast&&latestX-left>45&&<text x={latestX-4} y="198" textAnchor="end">{clock(latest.observedAt)}</text>}
    <text x={right} y="198" textAnchor="end">{forecast?clock(end):clock(latest.observedAt)}</text>
    {forecast&&<text x={right} y="216" textAnchor="end">Forecast · next 10 min</text>}
  </svg>;
}
