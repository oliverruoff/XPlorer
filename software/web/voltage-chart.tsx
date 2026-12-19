import {useEffect,useMemo,useRef,useState} from 'react';
import {batteryCharge,smoothVoltage,voltageHistoryWindow,voltageSampleInterval} from '../server/battery.ts';
import type {forecastVoltage} from '../server/battery.ts';
import type {PowerSample} from '../server/hardware.ts';
import {BatteryPower,netWatts} from './battery-power.tsx';

type History={
  samples:PowerSample[];
  range:{empty:number;full:number};
  forecast:ReturnType<typeof forecastVoltage>;
};
const formatVoltage=(voltage:number)=>voltage.toFixed(2)+' V';
const formatCharge=(voltage:number)=>Math.round(batteryCharge(voltage)*100)+'%';
const clock=(time:number)=>new Date(time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});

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
  const prediction=connected&&!error?history?.forecast??null:null;
  return <><section className="workspace voltage-chart">
    <h2>Battery voltage and charge</h2>
    {!connected||error?<p role="status">Voltage updates unavailable.</p>:!latest&&<p role="status">Waiting for voltage measurements.</p>}
    {latest&&history&&<>
      <p className="voltage-summary">
        <span><strong className="battery-voltage-series">{formatVoltage(latest.voltage)}</strong> smoothed voltage</span>
        <span><strong className="battery-charge-series">{formatCharge(latest.voltage)}</strong> estimated charge</span>
        {prediction&&<span>{prediction.provisional?'Early estimate':'Projected'} at {clock(prediction.observedAt)} <strong>{formatVoltage(prediction.voltage)} · {formatCharge(prediction.voltage)}</strong></span>}
      </p>
      <VoltagePlot samples={samples} forecast={prediction??null}/>
      <p className="muted">{prediction?
        `Forecast from ${prediction.sampleCount} recent ${prediction.sampleCount===1?'reading':'readings'}. Shading shows estimated uncertainty${prediction.provisional?' · tentative':''}.`:
        'Waiting for fresh battery readings to forecast.'}</p>
    </>}
    {history&&<details>
      <summary>How the battery percentage is calculated</summary>
      <p>The dashboard scales pack voltage linearly from <strong>{formatVoltage(history.range.empty)} at 0%</strong> to <strong>{formatVoltage(history.range.full)} at 100%</strong>.
        Load and cell imbalance affect the reading. The INA226 measures total pack voltage. The actual BMS cutoff and individual cell-group voltages are unverified.</p>
    </details>}
  </section>
  <section className="workspace voltage-chart power-chart">
    <h2>Battery net power</h2>
    {!connected||error?<p role="status">Power updates unavailable.</p>:!latest&&<p role="status">Waiting for power measurements.</p>}
    {latest&&history&&<>
      <p className="voltage-summary"><BatteryPower power={netWatts(history.samples.at(-1)!)}/></p>
      <PowerPlot raw={history.samples}/>
    </>}
  </section></>;
}

function usePlotWidth() {
  const ref=useRef<SVGSVGElement>(null);
  const [width,setWidth]=useState(492);
  useEffect(()=>{
    const element=ref.current;
    if(!element) return;
    const observer=new ResizeObserver(([entry])=>setWidth(Math.max(320,Math.round(entry.contentRect.width))));
    observer.observe(element);
    return ()=>observer.disconnect();
  },[]);
  return {ref,width};
}

function VoltagePlot({samples,forecast}:{samples:PowerSample[];forecast:History['forecast']}) {
  const {ref,width}=usePlotWidth();
  const latest=samples.at(-1)!;
  const start=Math.max(samples[0].observedAt,latest.observedAt-voltageHistoryWindow);
  const end=forecast?.observedAt??latest.observedAt;
  const duration=Math.max(voltageSampleInterval,end-start);
  const left=58,right=width-53,top=25,height=153;
  const x=(time:number)=>left+(right-left)*(time-start)/duration;
  const latestX=x(latest.observedAt);
  const levels=samples.map(sample=>sample.voltage);
  if(forecast) levels.push(...forecast.points.flatMap(point=>[point.low,point.high]));
  const low=Math.floor((Math.min(...levels)-.015)*20)/20;
  const high=Math.ceil((Math.max(...levels)+.015)*20)/20;
  const voltageY=(voltage:number)=>top+height*(high-voltage)/(high-low);
  const chargeY=(voltage:number)=>top+height*(1-batteryCharge(voltage));
  const series=[
    {className:'battery-voltage-series',y:voltageY},
    {className:'battery-charge-series',y:chargeY}
  ];
  return <svg ref={ref} viewBox={`0 0 ${width} 222`} role="img"
    aria-label="Battery voltage and estimated charge over time">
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
        const command=index===0?'M':'L';
        return command+x(sample.observedAt).toFixed(2)+','+y(sample.voltage).toFixed(2);
      }).join(' ');
      const bounds=forecast&&[
        ...forecast.points.map(point=>[x(point.observedAt),y(point.high)]),
        ...forecast.points.toReversed().map(point=>[x(point.observedAt),y(point.low)])
      ];
      return <g key={className} className={className}>
        {bounds&&<path d={`M${latestX},${y(latest.voltage)} L${bounds.map(point=>point.join(',')).join(' L')} Z`}
          fill="currentColor" fillOpacity=".13"/>}
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"/>
        <circle cx={latestX} cy={y(latest.voltage)} r="3" fill="currentColor"/>
        {forecast&&<path d={`M${latestX},${y(forecast.startVoltage)} ${forecast.points.map(point=>
          `L${x(point.observedAt)},${y(point.voltage)}`).join(' ')}`}
          fill="none" stroke="currentColor" strokeDasharray="5 4" strokeWidth="2"/>}
        {forecast&&<circle cx={x(forecast.observedAt)} cy={y(forecast.voltage)} r="3" fill="currentColor"/>}
      </g>;
    })}
    {forecast&&<line x1={latestX} x2={latestX} y1={top} y2={top+height} stroke="var(--muted)" strokeDasharray="2 4"/>}
    <text x={left} y="198">{clock(start)}</text>
    {forecast&&latestX-left>45&&<text x={latestX-4} y="198" textAnchor="end">{clock(latest.observedAt)}</text>}
    <text x={right} y="198" textAnchor="end">{clock(end)}</text>
    {forecast&&<text x={right} y="216" textAnchor="end">Forecast · {Math.round((end-latest.observedAt)/60_000)} min</text>}
  </svg>;
}

function PowerPlot({raw}:{raw:PowerSample[]}) {
  const {ref,width}=usePlotWidth();
  const left=58,right=width-24;
  const start=raw[0].observedAt,end=raw.at(-1)!.observedAt;
  const x=(time:number)=>left+(right-left)*(time-start)/Math.max(1,end-start);
  const powers=raw.map(netWatts);
  const step=Math.max(1,Math.ceil((Math.max(0,...powers)-Math.min(0,...powers))/5));
  const upper=Math.max(step,Math.ceil(Math.max(...powers)/step)*step);
  const lower=Math.min(-step,Math.floor(Math.min(...powers)/step)*step);
  const powerY=(watts:number)=>15+163*(upper-watts)/(upper-lower);
  const zero=powerY(0);
  const powerPath=raw.map(({observedAt},i)=>{
    const move=!i||observedAt-raw[i-1].observedAt>2*voltageSampleInterval;
    return `${move?'M':'L'}${x(observedAt)},${powerY(powers[i])}`;
  }).join(' ');
  return <svg ref={ref} viewBox={`0 0 ${width} 212`} role="img"
    aria-label="Net battery power over time. Positive watts indicate charging, negative watts indicate discharge.">
    <defs>
      <linearGradient id="net-power" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={zero-1} y2={zero+1}>
        <stop className="power-in" offset="0" stopColor="currentColor"/>
        <stop className="power-out" offset="1" stopColor="currentColor"/>
      </linearGradient>
    </defs>
    {Array.from({length:1+(upper-lower)/step},(_,i)=>upper-i*step).map(w=><g key={w}>
      <line x1={left} x2={right} y1={powerY(w)} y2={powerY(w)} stroke={w?'var(--line)':'var(--muted)'} strokeDasharray={w?undefined:'4 3'}/>
      {(!w||Math.abs(powerY(w)-zero)>14)&&<text x={left-8} y={powerY(w)+4} textAnchor="end">{w>0?'+':''}{w} W</text>}
    </g>)}
    <path className="battery-power-series" d={powerPath} fill="none" stroke="url(#net-power)" strokeWidth="2" strokeLinejoin="round"/>
    <circle cx={x(end)} cy={powerY(powers.at(-1)!)} r="3" fill="url(#net-power)"/>
    <text x={left} y="198">{clock(start)}</text>
    {end-start>120000&&<text x={(left+right)/2} y="198" textAnchor="middle">{clock((start+end)/2)}</text>}
    {end>start&&<text x={right} y="198" textAnchor="end">{clock(end)}</text>}
  </svg>;
}
