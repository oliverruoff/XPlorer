import React,{useEffect,useId,useState} from 'react';
import type {WheelSample} from '../server/hardware.ts';
import './wheel-telemetry.css';

type Pose=NonNullable<WheelSample['pose']>;
const maxPoints=6000;
// CAD wheel centre at Y=71.85074 mm, drive axle at Y=-66.5 mm.
const casterX=-.13835074;

function wheel(pose:Pose,side:-1|0|1) {
  const forward=side===0?casterX:0;
  const lateral=side*pose.track/2;
  const cos=Math.cos(pose.yaw),sin=Math.sin(pose.yaw);
  return [pose.x+forward*cos-lateral*sin,-(pose.y+forward*sin+lateral*cos)];
}

export function WheelPath({wheels,controls}:{wheels:WheelSample|null;controls?:React.ReactNode}) {
  const pose=wheels?.pose;
  const grid=useId();
  const [history,setHistory]=useState<Pose[]>([]);
  useEffect(()=>{
    if(!pose) return;
    setHistory(previous=>{
      const last=previous.at(-1);
      if(last?.segment===pose.segment&&last.x===pose.x&&last.y===pose.y&&last.yaw===pose.yaw) return previous;
      return [...previous.slice(1-maxPoints),pose];
    });
  },[pose]);

  const robot=pose??history.at(-1);
  const missingChannels=(['Left','Right'] as const).flatMap((side,index)=>{
    const a=wheels?.channels?.[index*2]??0;
    const b=wheels?.channels?.[index*2+1]??0;
    if(a===0&&b>=16) return [`${side} A`];
    if(b===0&&a>=16) return [`${side} B`];
    return [];
  });
  const track=robot?.track??.173;
  const first=history[0]??robot;
  let minX=first?.x??0,maxX=minX,minY=-(first?.y??0),maxY=minY;
  for(const point of history) {
    minX=Math.min(minX,point.x);
    maxX=Math.max(maxX,point.x);
    minY=Math.min(minY,-point.y);
    maxY=Math.max(maxY,-point.y);
  }
  const margin=.22;
  const plot={x:minX-margin,y:minY-margin,width:maxX-minX+2*margin,height:maxY-minY+2*margin};
  const viewBox=Object.values(plot).join(' ');
  const trail=(side:-1|0|1)=>history.map((point,index)=>
    `${history[index-1]?.segment===point.segment?'L':'M'}${wheel(point,side).join(' ')}`
  ).join(' ');

  return <section className="workspace wheel-path">
    <h2>Encoder path</h2>
    <div className="wheel-path-legend">
      {(['Left','Right'] as const).map((label,index)=><span key={label} className={index===0?'wheel-left':'wheel-right'}>
        ● {label} <output>{robot?.net?.[index]??'—'} net / {robot?.travel?.[index]??'—'} moved ticks</output>
      </span>)}
      <span className="wheel-caster">● Caster</span>
      <button disabled={!robot} onClick={()=>setHistory(robot?[robot]:[])}>Clear path</button>
    </div>
    <div className="wheel-path-body">
      {controls}
      <svg viewBox={viewBox} role="img" aria-label="Top-down robot with left, right and caster wheel trails">
        <defs><pattern id={grid} width=".1" height=".1" patternUnits="userSpaceOnUse">
          <path d="M.1 0H0V.1" className="wheel-grid" vectorEffect="non-scaling-stroke"/>
        </pattern></defs>
        <rect {...plot} fill={`url(#${grid})`}/>
        <g transform={`translate(${robot?.x??0} ${-(robot?.y??0)}) rotate(${-(robot?.yaw??0)*180/Math.PI})`}>
          <path d="M.046 -.1125 H-.0665 A.1125 .1125 0 0 0 -.0665 .1125 H.046 Z"
            className="wheel-body" vectorEffect="non-scaling-stroke"/>
        </g>
        <path d={trail(1)} className="wheel-left wheel-trail" vectorEffect="non-scaling-stroke"/>
        <path d={trail(-1)} className="wheel-right wheel-trail" vectorEffect="non-scaling-stroke"/>
        <path d={trail(0)} className="wheel-caster wheel-trail" vectorEffect="non-scaling-stroke"/>
        <g transform={`translate(${robot?.x??0} ${-(robot?.y??0)}) rotate(${-(robot?.yaw??0)*180/Math.PI})`}>
          <circle cx="0" cy={-track/2} r=".009" className="wheel-left"/>
          <circle cx="0" cy={track/2} r=".009" className="wheel-right"/>
          <circle cx={casterX} cy="0" r=".009" className="wheel-caster"/>
        </g>
      </svg>
    </div>
    <p>{!pose?'Waiting for live encoder pose. ':''}{robot&&(robot.calibrated?
      `10 cm grid · ${(robot.distance??0).toFixed(3)} m travelled`:
      `10 cm grid · ${(robot.distance??0).toFixed(3)} m nominal · assumed 1,000 ticks/rev and wheel polarity`)}</p>
    {wheels?.channels&&<p className="muted">Signal edges A / B · Left {wheels.channels.slice(0,2).join(' / ')}
      {' · '}Right {wheels.channels.slice(2).join(' / ')}</p>}
    {missingChannels.length>0&&<p role="status">No signal on {missingChannels.join(', ')}. The affected wheel has no reliable direction or distance.</p>}
  </section>;
}
