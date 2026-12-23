import {readFileSync} from 'node:fs';
import {heldByLoad,motorStep,straightSpeed} from './motor-model.ts';
import {inside,segmentFree} from '../server/planning.ts';
import {corridor} from '../server/corridor.ts';
import {driveRoute} from '../server/navigation.ts';
import {chassisRadius,lidarBehindAxle as offset} from '../server/chassis.ts';
import type {Pose,Revision} from '../server/schema.ts';
import type {Decision,Incident} from '../server/recovery.ts';
import {Recovery} from '../server/recovery.ts';

export const scenarios=['free','detour','door','closed','stall','blind','cancel','reset'] as const;
export const carpets=['rugEntry','rugTurn','rugBypass','rugHome','rugHigh'] as const;
export type Scenario=typeof scenarios[number]|typeof carpets[number];
const backup:Revision=JSON.parse(readFileSync(new URL('../../backups/maps/Erdgeschoss_v1.json',import.meta.url),'utf8'));
export const rooms=backup.annotations.filter(a=>a.kind==='room');
// Independent dashboard-style click targets. Sample known, statically clear
// cells inside the destination room before running the controller. No filtering
// on drive success, actual distance travelled or sensor observations.
export function clickTarget(from:number,to:number,seed:number):Pose{
  const {grid}=backup,room=rooms[to],points:Pose[]=[];
  for(let i=0;i<grid.cells.length;i++){
    if(grid.cells[i]!==0)continue;
    const x=grid.origin.x+(i%grid.width+.5)*grid.resolution,y=grid.origin.y+(Math.floor(i/grid.width)+.5)*grid.resolution;
    if(Math.hypot(x-room.arrival.x,y-room.arrival.y)>.12&&inside({x,y},room.vertices))points.push({x,y,heading:0});
  }
  const offset=(Math.imul(seed+31*from+71*to,2654435761)>>>0)%points.length;
  for(const extra of [.06,.03,0])for(let n=0;n<points.length;n++){
    const p=points[(offset+n)%points.length];
    if(segmentFree(backup,p,p,extra)&&corridor(backup,rooms[from].arrival,p))return p;
  }
  throw new Error('No click target for '+room.name);
}
export function homePlan(from:number,to:number,destination?:Pose){
  if(!rooms[from]||!rooms[to]||from===to)throw new Error('Zwei unterschiedliche Räume auswählen');
  const start=rooms[from].arrival,goal=destination??rooms[to].arrival;
  const targets=corridor(backup,start,goal);
  if(targets)return {map:backup,start,goal,targets};
  throw new Error('Kein sicherer Weg zwischen den Räumen');
}
function laboratory(){
  const width=88,height=56,resolution=.05,origin={x:0,y:0};
  const cells=Array.from({length:width*height},(_,i)=>{
    const x=i%width,y=Math.floor(i/width);
    return x===0||x===width-1||y===0||y===height-1||x<18&&y>40||x>61&&y<11||x>31&&x<40&&y>47?100:0;
  });
  const map:Revision={id:'sim',floor:'Labor',grid:{width,height,resolution,origin,cells},annotations:[]};
  const start={x:.625,y:1.425,heading:0},goal={...start,x:3.775};
  return {map,start,goal,targets:[goal]};
}
export type Timing='ideal'|'bridge'|'slow'|'rough';
export async function simulate(scenario:Scenario|'home',seed=42,choice:Decision='retry',from=0,to=1,marked=true,timing:Timing='ideal',destination?:Pose,floorPhoto?:Parameters<typeof driveRoute>[4]['floorPhoto']){
  const model=typeof process!=='undefined'?process.env.XPLORER_SIM_MOTOR:undefined;
  const physical=model==='floor'||model==='resistance'||model==='lip';
  if(physical&&process.env.XPLORER_SIM_CURVES==='1')throw Error('Unequal wheel PWM is not calibrated for the motor model');
  let heldMs=0,lipHeldMs=0,peakAcceleration=0,accelerationCost=0;
  const delayed=timing!=='ideal',samplePeriod=timing==='slow'?200:100;
  const rough=timing==='rough',dropout=rough?.05:.003,noise=rough?.016:.006;
  let motorLeft=0,motorRight=0,nextWrite=35,observed=0;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)-.5;
  const home=scenario==='home'||scenario==='rugHome';
  if(scenario==='rugHome'){from=2;to=4;}
  const {map:base,start,goal,targets}=home?homePlan(from,to,destination):laboratory();
  if(scenario==='rugEntry'||scenario==='rugHigh'){start.y=.725;goal.y=2.025;}
  if(scenario==='rugTurn'){goal.x=2.325;goal.y=1.885;}
  const rect=(x:number,y:number,u:number,v:number)=>[{x,y},{x:u,y},{x:u,y:v},{x,y:v}];
  const rug=scenario==='rugTurn'?rect(.25,.75,2.85,2.25):scenario==='rugBypass'?rect(1.8,1.05,2.45,1.8):
    scenario==='rugEntry'||scenario==='rugHigh'?rect(1.85,.1,3.05,2.7):scenario==='rugHome'?rect(5.8,-2.7,6.6,-1.9):null;
  const map:Revision=rug?{...base,annotations:[...base.annotations,{kind:'carpet',name:'Testteppich',vertices:rug}]}:base;
  let edgeStops=0,turnStalls=0,onRug=false,blockedEdge=false,blockedTurn=false;
  const entries:number[]=[];
  const {width,height,resolution,origin,cells}=map.grid;
  const zones=map.annotations.filter(a=>a.kind==='keep-out');
  let t=0,left=0,right=0,vl=0,vr=0,collision=false,reverse=false;
  let axle={x:start.x+offset*Math.cos(start.heading),y:start.y+offset*Math.sin(start.heading),yaw:start.heading},odom={...axle};
  const track=physical?.180:.187,controller=new AbortController(),broker=new Recovery();
  const truth=()=>({x:axle.x-offset*Math.cos(axle.yaw),y:axle.y-offset*Math.sin(axle.yaw),heading:axle.yaw});
  const incidents:(Incident&{time:number})[]=[];
  const frames:{t:number;pose:Pose;estimate:Pose;route:Pose[];obstacle:boolean;left:number;right:number}[]=[];
  let estimate=start,path=[start,...targets],replans=0,minGap=Infinity;
  const obstacle=()=>scenario==='detour'||scenario==='closed'||scenario==='door'&&t<19000;
  const blocked=(x:number,y:number)=>x<0||y<0||x>=width||y>=height||cells[y*width+x]!==0||obstacle()&&x>=40&&x<=44&&(scenario!=='detour'||y>=23&&y<=32);
  function scan(){
    const p=truth();
    const ranges=Array.from({length:360},(_,i)=>{
      if(scenario==='blind'&&t>900||random()<dropout)return null;
      const a=p.heading+(i-180)*Math.PI/180,dx=Math.cos(a),dy=Math.sin(a);
      for(let d=.03;d<6;d+=.01){
        const x=Math.floor((p.x-origin.x+d*dx)/resolution),y=Math.floor((p.y-origin.y+d*dy)/resolution);
        if(blocked(x,y))return cells[y*width+x]===100||!home?d+random()*noise:null;
      }
      return null;
    });
    return {ranges,yaw:0,observedAt:t+1};
  }
  // Firmware reports encoders every 100 ms. The dashboard writes drive
  // requests on a separate 35 ms timer. Hold the last samples between ticks.
  let reported=odom,reportedScan=delayed?scan():null;
  function step(p:typeof axle,l:number,r:number){
    const turn=(r-l)*.01/track,d=(l+r)*.005;
    return {x:p.x+d*Math.cos(p.yaw+turn/2),y:p.y+d*Math.sin(p.yaw+turn/2),yaw:p.yaw+turn};
  }
  const clock={now:()=>t,async advance(ms:number){
    for(let i=0;i<ms;i+=10){
       t+=10;if(t>300000)throw new Error('Simulation timeout');
      if(scenario==='cancel'&&t>=1500)controller.abort();
      if(!delayed||t>nextWrite){motorLeft=left;motorRight=right;if(delayed)nextWrite+=35;}
      let gain=scenario==='stall'&&t>1000?0:.0016;
      if(rug){
        // Sample both drive-wheel contacts. The carpet is invisible to LiDAR.
        const cos=Math.cos(axle.yaw),sin=Math.sin(axle.yaw);
        const left=motorLeft,right=motorRight;
        const rolling=left*right>0,turning=left*right<0;
        let contact=false,edge=false,angle=0;
        for(const side of [-1,1]){
          const x=axle.x-side*track/2*sin,y=axle.y+side*track/2*cos;
          if(inside({x,y},rug)){contact=true;continue;}
          const step=Math.sign(left)*.012;
          if(rolling&&inside({x:x+step*cos,y:y+step*sin},rug)){
            edge=true;
            const normal=x<=rug[0].x||x>=rug[2].x?Math.abs(cos):Math.abs(sin);
            angle=Math.max(angle,Math.acos(Math.min(1,normal)));
          }
        }
        onRug||=contact;
        const stuck=edge&&(angle>.29||Math.abs(left)<135||scenario==='rugHigh');
        const locked=contact&&turning&&Math.abs(vl-vr)<.04&&Math.abs(left)<166;
        if(stuck&&!blockedEdge)edgeStops++;
        if(locked&&!blockedTurn)turnStalls++;
        if(edge&&!stuck&&!blockedEdge)entries.push(angle*180/Math.PI);
        blockedEdge=stuck;blockedTurn=locked;
        if(stuck||locked){gain=0;vl=vr=0;}
        else if(contact)gain*=turning?.63:.78;
      }
      if(physical){
        const straight=motorLeft!==0&&motorLeft===motorRight;
        // Fixed transverse strip on the free test lane, near a restart.
        const lip=model==='lip'&&scenario==='free'&&axle.x-start.x>=2.53&&axle.x-start.x<2.555;
        const held=straight&&heldByLoad(lip?'lip':model==='resistance'?'resistance':'floor',Math.abs(motorLeft),Math.abs((vl+vr)/2));
        if(held){heldMs+=10;if(lip)lipHeldMs+=10;}
        // Loaded straight profiles only. Pivots retain the legacy gain until
        // opposite-direction wheel measurements are available.
        const before=(vl+vr)/2;
        const speed=straight?straightSpeed(motorLeft)*gain/.0016:0;
        vl=held?0:motorStep(vl,straight?speed:motorLeft*gain);
        vr=held?0:motorStep(vr,straight?speed:motorRight*gain);
        const acceleration=Math.abs((vl+vr)/2-before)/.01;
        peakAcceleration=Math.max(peakAcceleration,acceleration);
        accelerationCost+=acceleration**2*.01;
      }else{
        vl+=(motorLeft*gain-vl)*.25;vr+=(motorRight*gain-vr)*.25;
      }
      odom=step(odom,vl,vr);
      // Unequal wheel slip is deliberately not reported by the encoders.
      axle=step(axle,vl*((rough?.982:.998)+random()*.01),vr*((rough?.988:.999)+random()*.01));
      if(delayed&&t%samplePeriod===0){reported=odom;reportedScan=scan();observed=t;}
      const p=truth();
      const col=Math.floor((p.x-origin.x)/resolution),row=Math.floor((p.y-origin.y)/resolution);
      for(let x=col-5;x<=col+5;x++)for(let y=row-5;y<=row+5;y++){
        const cx=origin.x+(x+.5)*resolution,cy=origin.y+(y+.5)*resolution;
        if(!blocked(x,y)&&!zones.some(zone=>inside({x:cx,y:cy},zone.vertices)))continue;
        const gap=Math.hypot(Math.max(0,Math.abs(cx-p.x)-resolution/2),Math.max(0,Math.abs(cy-p.y)-resolution/2))-chassisRadius;
        minGap=Math.min(minGap,gap);if(gap<0){collision=true;throw new Error('Collision');}
      }
    }
    frames.push({t,pose:truth(),estimate,route:path,obstacle:obstacle(),left,right});
  }};
  let error='';
  try{
    await driveRoute(marked?map:base,start,targets,controller.signal,{
      floorPhoto:floorPhoto?async (at,stop)=>{
        if(left||right)throw new Error('Photo during motion');
        return floorPhoto(at,stop);
      }:undefined,
      clock,read:async()=>({scan:reportedScan??scan(),wheels:{left:0,right:0,observedAt:(delayed?observed:t)+1,pose:{...(delayed?reported:odom),track,calibrated:true,segment:scenario==='reset'&&t>=900?'reset':'one'}}}),
      drive:(l,r)=>{left=l;right=r;reverse||=l<0&&r<0;},pose:p=>{estimate=p;},route:points=>{path=points;replans++;},
      help:async(event,signal)=>{
        if(left||right)throw new Error('Motion during handoff');
        incidents.push({...event,time:t});broker.poll();const response=broker.ask(event,signal);
        const request=broker.poll();if(!request)throw new Error('Missing incident');
        await clock.advance(4500);broker.decide(request.id,choice);return response;
      }
    },home&&!destination);
    if(delayed)await clock.advance(250); // include the physical stop, not just the command
  }catch(e){error=String((e as Error).message);}
  const end=truth();
  frames.push({t,pose:end,estimate,route:path,obstacle:obstacle(),left,right});
  return {scenario,map,goal,from,to,timing,heldMs,lipHeldMs,peakAcceleration,accelerationCost,edgeStops,turnStalls,onRug,entries,frames,incidents,error,elapsed:t,replans,reverse,collision,minGap,stopped:!left&&!right,miss:Math.hypot(end.x-goal.x,end.y-goal.y)};
}
