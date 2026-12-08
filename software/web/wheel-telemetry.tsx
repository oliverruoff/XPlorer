import React,{useEffect,useState} from 'react';
import type {WheelSample} from '../server/hardware.ts';
import './wheel-telemetry.css';

type Point={observedAt:number;value:number};
const windowMs=20_000;

function TelemetryPlot({title,point}:{title:string;point:Point|null}) {
  const [history,setHistory]=useState<Point[]>([]);
  const observedAt=point?.observedAt;
  const value=point?.value;
  useEffect(()=>{
    if(observedAt===undefined||value===undefined) {
      setHistory([]);
      return;
    }
    setHistory(previous=>previous.at(-1)?.observedAt===observedAt?previous:[
      ...previous.filter(sample=>sample.observedAt>observedAt-windowMs&&sample.observedAt<observedAt),
      {observedAt,value}
    ]);
  },[observedAt,value]);
  const low=Math.min(0,value??0,...history.map(sample=>sample.value));
  const high=Math.max(low+1,0,value??0,...history.map(sample=>sample.value));
  const y=(tick:number)=>108-96*(tick-low)/(high-low);
  const x=(time:number)=>1000*(1+(time-(observedAt??time))/windowMs);
  const path=history.map((sample,index)=>{
    const start=index===0||sample.observedAt-history[index-1].observedAt>1500;
    return `${start?'M':'L'}${x(sample.observedAt)},${y(sample.value)}`;
  }).join(' ');
  return <section className="workspace telemetry-plot">
    <h2>{title} <output>{point?`${point.value} ticks`:'—'}</output></h2>
    {!point?<p>No live data.</p>:<>
      <div className="telemetry-scale"><span>{high} ticks</span><span>{low} ticks</span></div>
      <svg viewBox="0 0 1000 120" preserveAspectRatio="none" role="img" aria-label={`${title} over the last 20 seconds`}>
        <path d="M0,12H1000 M0,108H1000" className="telemetry-grid" vectorEffect="non-scaling-stroke"/>
        <path d={path} className="telemetry-line" vectorEffect="non-scaling-stroke"/>
        <path d={`M988,${y(point.value)}H1000`} className="telemetry-line" vectorEffect="non-scaling-stroke"/>
      </svg>
      <div className="telemetry-time"><span>−20 s</span><span>Now</span></div>
    </>}
  </section>;
}

export function WheelTelemetry({wheels}:{wheels:WheelSample|null}) {
  return <div className="wheel-plots">
    <TelemetryPlot title="Left encoder" point={wheels&&{observedAt:wheels.observedAt,value:wheels.left}}/>
    <TelemetryPlot title="Right encoder" point={wheels&&{observedAt:wheels.observedAt,value:wheels.right}}/>
  </div>;
}
