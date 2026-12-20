import React,{useEffect,useState} from 'react';
import type {ScanSample} from '../server/hardware.ts';

const centre=240;
const plotRadius=210;

export function LidarView({scan,unavailable='Awaiting LiDAR'}:{scan:ScanSample|null;unavailable?:string}) {
  const farthest=scan?.ranges.reduce<number>((max,range)=>Math.max(max,range??0),0)??0;
  const targetRadius=farthest>0?Math.max(.5,Math.ceil(farthest*1.08*4)/4):null;
  const [heldRadius,setHeldRadius]=useState<number|null>(null);
  useEffect(()=>{
    // Show farther returns immediately. Wait briefly before zooming back in.
    if(targetRadius===null||heldRadius===null||targetRadius>heldRadius) {
      setHeldRadius(targetRadius);
      return;
    }
    if(targetRadius===heldRadius) return;
    const timeout=setTimeout(()=>setHeldRadius(targetRadius),800);
    return ()=>clearTimeout(timeout);
  },[targetRadius,heldRadius]);

  const radius=targetRadius===null?5:Math.max(targetRadius,heldRadius??0);
  const units=plotRadius/radius;
  const ringStep=radius<=1?.25:radius<=2?.5:radius<=5?1:radius<=10?2:2.5;
  const ringRadii=Array.from({length:Math.floor(radius/ringStep)},(_,index)=>(index+1)*ringStep);
  const points=scan?.ranges.flatMap((range,index)=>{
    if(range===null) return [];
    const angle=(index-180)*Math.PI/180+(scan.yaw??0);
    return [`M${(centre+range*units*Math.cos(angle)).toFixed(1)} ${(centre-range*units*Math.sin(angle)).toFixed(1)}h.01`];
  }).join(' ');
  return <div className="sensor-frame lidar-frame">
    <svg viewBox="0 0 480 480" role="img" aria-label={scan?`Live LiDAR point cloud, ${radius} m radius`:unavailable}>
      <g fill="none" stroke="currentColor" opacity=".14">
        {ringRadii.map(distance=><circle key={distance} cx={centre} cy={centre} r={distance*units}/>)}
        <path d="M30 240h420M240 30v420"/>
      </g>
      <path d={points} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/>
      <circle cx={centre} cy={centre} r="5" fill="currentColor"/>
    </svg>
    <span className="sensor-state">{!scan?unavailable:!farthest?'No LiDAR returns':
      `${scan.yaw===null?'Laser frame · ':''}${ringStep} m per ring`}</span>
  </div>;
}
