import React,{useEffect,useState} from 'react';
import type {ImuSample,WheelSample} from '../server/hardware.ts';
import {usePlotWidth} from './plot-width.ts';

const windowMs=20_000;
const acceleration=[{key:'ax',label:'X',dash:undefined},{key:'ay',label:'Y',dash:'7 3'},{key:'az',label:'Z',dash:'2 3'}] as const;
const rotation=[{key:'yawRate',label:'Z',dash:undefined}] as const;
const temperature=[
  {key:'mpu',label:'MPU6050',dash:undefined},
  {key:'pi',label:'Raspberry Pi CPU',dash:undefined},
  {key:'esp',label:'ESP32 (approx.)',dash:undefined}
] as const;
type Series=(typeof acceleration)[number]|(typeof rotation)[number]|(typeof temperature)[number];
type PlotSample={observedAt:number}&Partial<Record<Series['key'],number>>;

function Plot({title,unit,values,series,scale,center=0,card=false}:{title:string;unit:string;values:PlotSample[];series:readonly Series[];scale:number;center?:number;card?:boolean}) {
  const {ref,width}=usePlotWidth();
  const latest=values.at(-1)!;
  const limit=Math.max(scale,...values.flatMap(sample=>series.flatMap(axis=>{
    const value=sample[axis.key];
    return value===undefined?[]:[Math.abs(value-center)];
  })));
  const left=card?58:48,right=card?width-24:width-12;
  const x=(time:number)=>left+(right-left)*(1+(time-latest.observedAt)/windowMs);
  const y=(value:number)=>card?96.5-81.5*(value-center)/limit:68-54*(value-center)/limit;
  const legend=<p className={card?'voltage-summary':undefined}>{series.map(axis=>{
    const current=latest[axis.key];
    return <span key={axis.key}>
      <svg className={`plot-swatch plot-series-${axis.key}`} viewBox="0 0 24 8" aria-hidden="true">
        <line x1="0" x2="24" y1="4" y2="4" stroke="currentColor" strokeDasharray={axis.dash} strokeWidth="2"/>
      </svg>
      {axis.label} {current===undefined?'—':`${current.toFixed(2)} ${unit}`}
    </span>;
  })}</p>;
  return <figure>
    {card?legend:<figcaption>{title} ({unit})</figcaption>}
    <svg ref={ref} viewBox={`0 0 ${width} ${card?212:150}`} role="img" aria-label={title+' over the last 20 seconds'}>
      {[center+limit,center,center-limit].map(value=><g key={value}>
        <line x1={left} x2={right} y1={y(value)} y2={y(value)} stroke="var(--line)"/>
        <text x={left-8} y={y(value)+4} textAnchor="end">{value.toFixed(1)}{card?` ${unit}`:''}</text>
      </g>)}
      {series.map(axis=>{
        let previous=0;
        const path=values.map(sample=>{
          const value=sample[axis.key];
          if(value===undefined) {
            previous=0;
            return '';
          }
          const command=sample.observedAt-previous>1000?'M':'L';
          previous=sample.observedAt;
          return command+x(sample.observedAt).toFixed(1)+','+y(value).toFixed(1);
        }).join(' ');
        const current=latest[axis.key];
        return <g key={axis.key} className={`plot-series-${axis.key}`}><path d={path} fill="none" stroke="currentColor" strokeDasharray={axis.dash} strokeWidth="2"/>
          {current!==undefined&&<circle cx={right} cy={y(current)} r="3" fill="currentColor"/>}</g>;
      })}
      <text x={left} y={card?198:143}>−20 s</text><text x={right} y={card?198:143} textAnchor="end">Now</text>
    </svg>
    {!card&&legend}
  </figure>;
}

export function ImuChart({sample}:{sample:ImuSample|null}) {
  const [values,setValues]=useState<ImuSample[]>([]);
  useEffect(()=>{
    if(!sample) return;
    setValues(history=>history.at(-1)?.observedAt===sample.observedAt?history:
      [...history.filter(value=>value.observedAt>sample.observedAt-windowMs&&value.observedAt<sample.observedAt),sample]);
  },[sample]);

  return <section className="imu"><h2>MPU6050</h2>
    {!sample&&<p>No live IMU data.</p>}
    {values.length>0&&<div className="imu-plots">
      <Plot title="Acceleration" unit="m/s²" values={values} series={acceleration} scale={12}/>
      <Plot title="Yaw rate" unit="rad/s" values={values} series={rotation} scale={.1}/>
    </div>}
  </section>;
}

export function TemperatureChart({sample,cpu,wheels}:{sample:ImuSample|null;cpu:{celsius:number;observedAt:number}|null;wheels:WheelSample|null}) {
  const [temperatures,setTemperatures]=useState<PlotSample[]>([]);
  const observedAt=Math.max(sample?.observedAt??0,cpu?.observedAt??0,wheels?.observedAt??0);
  const mpu=sample?.temperatureC,pi=cpu?.celsius,esp=wheels?.espTemperatureC;
  useEffect(()=>{
    if(!observedAt) {
      setTemperatures([]);
      return;
    }
    setTemperatures(history=>{
      const previous=history.at(-1);
      if(previous?.observedAt===observedAt&&previous.mpu===mpu&&previous.pi===pi&&previous.esp===esp) return history;
      return [...history.filter(value=>value.observedAt>observedAt-windowMs&&value.observedAt<observedAt),{observedAt,mpu,pi,esp}];
    });
  },[observedAt,mpu,pi,esp]);
  const readings=temperatures.flatMap(value=>temperature.flatMap(({key})=>value[key]??[]));
  const center=readings.length?Math.round((Math.min(...readings)+Math.max(...readings))/2):0;
  return <section className="workspace voltage-chart temperature-chart" aria-labelledby="temperature-heading">
    <h2 id="temperature-heading">Temperatures</h2>
    <div className="imu-plots">
      {readings.length?<Plot title="Chip temperatures" unit="°C" values={temperatures} series={temperature} scale={1} center={center} card/>:
        <p>No live temperature data.</p>}
    </div>
  </section>;
}
