// One odometry frame in, one simulated command out. No ROS ground truth here.
import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
import {driveRoute} from '../server/navigation.ts';
import {changes} from '../server/changes.ts';
import {corridor} from '../server/corridor.ts';
import {lidarBehindAxle} from '../server/chassis.ts';
import {motorStep,straightSpeed} from '../sim/motor-model.ts';

const load=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
const map=load('../../backups/maps/Erdgeschoss_v1.json');
const room=name=>map.annotations.find(a=>a.kind==='room'&&a.name===name).arrival;
const crossing=process.env.XPLORER_CROSSING==='1';
const {x,y,heading}=room('Büro');
const [ax,ay,yaw]=crossing?load('./crossing.json').axle:[x,y,heading];
let pose={x:ax-lidarBehindAxle*Math.cos(yaw),y:ay-lidarBehindAxle*Math.sin(yaw),heading:yaw};
const tracker=changes(map),distance=.4;
const input=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const send=data=>process.stdout.write(JSON.stringify(data)+'\n');
let sample,t=0,left=0,right=0,vl=0,vr=0,near=false;
const events=[];
async function readFrame(){
  const line=await input.next();
  if(line.done)throw Error('Gazebo disconnected');
  sample=JSON.parse(line.value);
  const dt=sample.t-t;
  if(dt<0||dt>200||Math.abs(sample.scan.observedAt-sample.wheels.observedAt)>300)throw Error('Sensor gap');
  const straight=left!==0&&left===right;
  const l=straight?straightSpeed(left):left*.0016,r=straight?l:right*.0016;
  for(let i=0;i<Math.round(dt/10);i++){
    vl=motorStep(vl,l);vr=motorStep(vr,r);
  }
  t=sample.t;
}
function reply(){
  send({t,pose,left,right,v:(vl+vr)/2,w:(vr-vl)/.18,near,events:events.splice(0)});
}
const io={
  fullController:true,
  clock:{now:()=>t,advance:async ms=>{
    const until=t+ms;
    while(t<until){reply();await readFrame();}
  }},
  read:async()=>sample,
  drive:(l,r)=>{left=l;right=r;},
  pose:p=>{pose=p;},
  observe:(hits,free,now)=>tracker.observe(hits,free,now,false),
  motionNear:p=>near=tracker.movingNearby(p.x,p.y,distance),
  movingBuffer:()=>({ids:tracker.movingCells(),distance}),
  route:points=>events.push({replan:points})
};
try{
  await readFrame();
  const goal=room(process.argv[2]??'Wohnzimmer');
  const path=corridor(map,pose,goal);
  if(!path)throw Error('No initial path');
  events.push({path});
  await driveRoute(map,pose,path,new AbortController().signal,io,!crossing);
  send({done:true,t,pose});
}catch(error){send({error:error.message,t,pose});process.exitCode=1;}
finally{process.stdin.destroy();}
