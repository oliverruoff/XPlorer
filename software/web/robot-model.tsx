import React,{useEffect,useRef} from 'react';
import type {ImuSample} from '../server/hardware.ts';

import {useRobotName} from './robot-name.ts';
export function RobotModel({sample,rest}:{sample:ImuSample|null;rest:[number,number,number]|null}) {
  const robotName=useRobotName();
  const frame=useRef<HTMLIFrameElement>(null);
  const motion=sample&&rest?{ax:sample.ax-rest[0],ay:sample.ay-rest[1],az:sample.az-rest[2]}:null;
  const magnitude=motion?Math.hypot(motion.ax,motion.ay,motion.az):null;
  const moving=magnitude!==null&&magnitude>=.3;
  const update=()=>frame.current?.contentWindow?.postMessage({type:'xplorer-acceleration',sample:moving?motion:null},location.origin);
  useEffect(update,[sample,rest]);
  return <>
    <iframe ref={frame} className="robot-model" title={`${robotName} 3D assembly`} src="/robot-model?mode=dashboard" onLoad={update}/>
    <p className="model-reading">
      {motion&&moving?<><strong>{magnitude?.toFixed(2)} m/s²</strong> relative to rest
        <span> X {motion.ax.toFixed(2)} · Y {motion.ay.toFixed(2)} · Z {motion.az.toFixed(2)} m/s²</span></>:
        magnitude!==null?'At rest · below 0.30 m/s²':sample?'Rest reference unavailable':'Waiting for live acceleration'}
    </p>
    <p className="model-caption">Relative to the measured level rest position. Tilting changes the reading.</p>
  </>;
}
