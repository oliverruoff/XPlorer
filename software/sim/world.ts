import {readFileSync} from 'node:fs';
import {inside,route,segmentFree,smoothPath} from '../server/planning.ts';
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
export function homePlan(from:number,to:number){
  if(!rooms[from]||!rooms[to]||from===to)throw new Error('Zwei unterschiedliche Räume auswählen');
  const start=rooms[from].arrival,goal=rooms[to].arrival;
  for(const extra of [.1,.05,0]){
    const steps=route(backup,start,p=>Math.hypot(p.x-goal.x,p.y-goal.y)<=backup.grid.resolution*Math.SQRT1_2,extra);
    if(steps&&segmentFree(backup,steps.at(-1)??start,goal,extra))return {map:backup,start,goal,targets:smoothPath(backup,start,[...steps,goal],extra)};
  }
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
export async function simulate(scenario:Scenario|'home',seed=42,choice:Decision='retry',from=0,to=1,marked=true){
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)-.5;
  const home=scenario==='home'||scenario==='rugHome';
  if(scenario==='rugHome'){from=2;to=4;}
  const {map:base,start,goal,targets}=home?homePlan(from,to):laboratory();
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
  const track=.187,controller=new AbortController(),broker=new Recovery();
  const truth=()=>({x:axle.x-offset*Math.cos(axle.yaw),y:axle.y-offset*Math.sin(axle.yaw),heading:axle.yaw});
  const incidents:(Incident&{time:number})[]=[];
  const frames:{t:number;pose:Pose;estimate:Pose;route:Pose[];obstacle:boolean;left:number;right:number}[]=[];
  let estimate=start,path=[start,...targets],replans=0,minGap=Infinity;
  const obstacle=()=>scenario==='detour'||scenario==='closed'||scenario==='door'&&t<19000;
  const blocked=(x:number,y:number)=>x<0||y<0||x>=width||y>=height||cells[y*width+x]!==0||obstacle()&&x>=40&&x<=44&&(scenario!=='detour'||y>=23&&y<=32);
  function scan(){
    const p=truth();
    const ranges=Array.from({length:360},(_,i)=>{
      if(scenario==='blind'&&t>900||random()<.003)return null;
      const a=p.heading+(i-180)*Math.PI/180,dx=Math.cos(a),dy=Math.sin(a);
      for(let d=.03;d<6;d+=.01){
        const x=Math.floor((p.x-origin.x+d*dx)/resolution),y=Math.floor((p.y-origin.y+d*dy)/resolution);
        if(blocked(x,y))return cells[y*width+x]===100||!home?d+random()*.006:null;
      }
      return null;
    });
    return {ranges,yaw:0,observedAt:t+1};
  }
  function step(p:typeof axle,l:number,r:number){
    const turn=(r-l)*.01/track,d=(l+r)*.005;
    return {x:p.x+d*Math.cos(p.yaw+turn/2),y:p.y+d*Math.sin(p.yaw+turn/2),yaw:p.yaw+turn};
  }
  const clock={now:()=>t,async advance(ms:number){
    for(let i=0;i<ms;i+=10){
      t+=10;if(t>90000)throw new Error('Simulation timeout');
      if(scenario==='cancel'&&t>=1500)controller.abort();
      let gain=scenario==='stall'&&t>1000?0:.0016;
      if(rug){
        // Sample both drive-wheel contacts. The carpet is invisible to LiDAR.
        const cos=Math.cos(axle.yaw),sin=Math.sin(axle.yaw);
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
      vl+=(left*gain-vl)*.25;vr+=(right*gain-vr)*.25;
      odom=step(odom,vl,vr);axle=step(axle,vl*(.998+random()*.01),vr*(.999+random()*.01));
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
      clock,read:async()=>({scan:scan(),wheels:{left:0,right:0,observedAt:t+1,pose:{...odom,track,calibrated:true,segment:scenario==='reset'&&t>=900?'reset':'one'}}}),
      drive:(l,r)=>{left=l;right=r;reverse||=l<0&&r<0;},pose:p=>{estimate=p;},route:points=>{path=points;replans++;},
      help:async(event,signal)=>{
        if(left||right)throw new Error('Motion during handoff');
        incidents.push({...event,time:t});broker.poll();const response=broker.ask(event,signal);
        const request=broker.poll();if(!request)throw new Error('Missing incident');
        await clock.advance(4500);broker.decide(request.id,choice);return response;
      }
    },home);
  }catch(e){error=String((e as Error).message);}
  const end=truth();
  frames.push({t,pose:end,estimate,route:path,obstacle:obstacle(),left,right});
  return {scenario,map,goal,from,to,edgeStops,turnStalls,onRug,entries,frames,incidents,error,elapsed:t,replans,reverse,collision,minGap,stopped:!left&&!right,miss:Math.hypot(end.x-goal.x,end.y-goal.y)};
}
