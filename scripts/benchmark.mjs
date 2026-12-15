// Run independent room pairs in separate workers. No hardware, API keys or ROS required.
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import * as lab from '../software/sim/world.ts';
const {simulate,rooms,clickTarget}=lab;
const out=resolve(process.argv[2]??'dist/benchmark');
if(isMainThread){
  mkdirSync(out,{recursive:true});
  const seeds=(process.argv[3]??'42').split(',').map(Number);
  const pairs=rooms.flatMap((_,a)=>rooms.flatMap((_,b)=>a===b?[]:[[a,b]]));
  const subset=process.argv[4]?.split(',');
  const jobs=seeds.flatMap(seed=>pairs.filter(([a,b])=>!subset||subset.includes(`${a}${b}`)).map(([from,to])=>({seed,from,to,out})));
  const workers=Number(process.env.WORKERS??5);
  if(!jobs.length||!seeds.every(Number.isSafeInteger)||!Number.isSafeInteger(workers)||workers<1)throw new Error('Invalid jobs, seeds or worker count');
  const results=[];
  async function lane(){
    const worker=new Worker(new URL(import.meta.url),{workerData:true});
    try{while(jobs.length){
      const job=jobs.shift();
      const result=await new Promise((ok,fail)=>{
        const done=r=>{worker.off('error',fail);ok(r);};
        worker.once('message',done);worker.once('error',fail);worker.postMessage(job);
      });
      results.push(result);console.log(result.key,result.ok?'OK':result.error||'miss',result.seconds,result.cm,result.gapCm,result.replans);
    }}finally{await worker.terminate();}
  }
  await Promise.all(Array.from({length:Math.min(workers,jobs.length)},lane));
  results.sort((a,b)=>a.key.localeCompare(b.key));
  writeFileSync(resolve(out,'results.json'),JSON.stringify(results,null,2));
  console.log('Reached:',results.filter(r=>r.ok).length,'/',results.length,'collisions:',results.filter(r=>r.collision).length);
}else if(workerData){
  parentPort.on('message',async({from,to,seed,out})=>{
    const key=`${seed}-${from}${to}`;
    const timing=process.env.TIMING??'ideal';
    if(!['bridge','ideal','slow','rough'].includes(timing))throw new Error('Unknown timing');
    const point=process.env.CLICKS==='1'?clickTarget(from,to,seed):undefined;
    const run=await simulate('home',seed,'retry',from,to,true,timing,point);
    const {frames,incidents,miss,elapsed,collision,minGap,error,replans,stopped}=run;
    const round=n=>Math.round(n*100)/100;
    const last=frames.at(-1),yaw=last.pose.heading-run.goal.heading;
    const degrees=round(Math.abs(Math.atan2(Math.sin(yaw),Math.cos(yaw)))*180/Math.PI);
    const motor=process.env.XPLORER_SIM_MOTOR;
    const dynamics=motor?{motor,heldMs:run.heldMs,peakAcceleration:run.peakAcceleration,accelerationCost:run.accelerationCost}:{};
    const result={...dynamics,key,timing,point,from:rooms[from].name,to:rooms[to].name,seed,ok:!error&&!collision&&stopped&&miss<.1&&(!!point||degrees<12),
      seconds:elapsed/1000,cm:round(miss*100),degrees,gapCm:Number.isFinite(minGap)?round(minGap*100):null,collision,stopped,error,replans,requests:incidents.length};
    const trace=frames.map(({t,pose:p,estimate:q,left,right})=>[t,p.x,p.y,p.heading,q.x,q.y,q.heading,left,right]);
    writeFileSync(resolve(out,key+'.json'),JSON.stringify({result,trace,route:frames[0].route,incidents}));
    parentPort.postMessage(result);
  });
}
