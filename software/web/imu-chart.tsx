import React,{useEffect,useState} from 'react';
import type {ImuSample} from '../server/hardware.ts';

const windowMs=20_000;
const acceleration=[{key:'ax',label:'X',color:'#b3354b'},{key:'ay',label:'Y',color:'#16694b'},{key:'az',label:'Z',color:'#2667aa'}] as const;
const rotation=[{key:'yawRate',label:'Z',color:'#6b3bad'}] as const;
type Series=(typeof acceleration)[number]|(typeof rotation)[number];

function Plot({title,unit,values,series,scale}:{title:string;unit:string;values:ImuSample[];series:readonly Series[];scale:number}) {
  const latest=values.at(-1)!;
  const limit=Math.max(scale,...values.flatMap(sample=>series.map(axis=>Math.abs(sample[axis.key]))));
  const x=(time:number)=>48+432*(1+(time-latest.observedAt)/windowMs);
  const y=(value:number)=>68-54*value/limit;
  return <figure>
    <figcaption>{title} ({unit})</figcaption>
    <svg viewBox="0 0 492 150" role="img" aria-label={title+' over the last 20 seconds'}>
      {[limit,0,-limit].map(value=><g key={value}>
        <line x1="48" x2="480" y1={y(value)} y2={y(value)} stroke="#d8e2dd"/>
        <text x="43" y={y(value)+4} textAnchor="end">{value.toFixed(1)}</text>
      </g>)}
      {series.map(axis=>{
        let previous=0;
        const path=values.map(sample=>{
          const command=sample.observedAt-previous>1000?'M':'L';
          previous=sample.observedAt;
          return command+x(sample.observedAt).toFixed(1)+','+y(sample[axis.key]).toFixed(1);
        }).join(' ');
        return <g key={axis.key}><path d={path} fill="none" stroke={axis.color} strokeWidth="2"/>
          <circle cx="480" cy={y(latest[axis.key])} r="3" fill={axis.color}/></g>;
      })}
      <text x="48" y="143">−20 s</text><text x="480" y="143" textAnchor="end">Now</text>
    </svg>
    <p>{series.map(axis=><span key={axis.key} style={{color:axis.color}}>{axis.label} {latest[axis.key].toFixed(2)} {unit}</span>)}</p>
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
