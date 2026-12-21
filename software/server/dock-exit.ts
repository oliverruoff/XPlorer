import {chassisRadius,inChassis,lidarBehindAxle} from './chassis.ts';
import {inside,segmentFree} from './planning.ts';
import type {Pose,Revision} from './schema.ts';

export type DockExitStep={distance:number}|{turn:number};
export const dockExitMargin=.004;
export const wrapDockAngle=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
export function withStoppingRoom(step:DockExitStep):DockExitStep {
  return 'distance' in step?{distance:step.distance+.012}:{turn:step.turn+Math.sign(step.turn)*.10};
}

export function exitPose(start:Pose,step:DockExitStep,fraction=1):Pose {
  const c=Math.cos(start.heading),s=Math.sin(start.heading);
  if('distance' in step)return {x:start.x-step.distance*fraction*c,y:start.y-step.distance*fraction*s,heading:start.heading};
  const heading=wrapDockAngle(start.heading+step.turn*fraction);
  return {x:start.x+lidarBehindAxle*(c-Math.cos(heading)),
    y:start.y+lidarBehindAxle*(s-Math.sin(heading)),heading};
}

export function exitSweep(start:Pose,step:DockExitStep) {
  const count=Math.max(1,Math.ceil('distance' in step?step.distance/.008:Math.abs(step.turn)/.035));
  return Array.from({length:count+1},(_,i)=>exitPose(start,step,i/count));
}

export function inExitFootprint(pose:Pose,x:number,y:number,cellHalf=0) {
  const c=Math.cos(pose.heading),s=Math.sin(pose.heading),dx=x-pose.x,dy=y-pose.y;
  return inChassis(dx*c+dy*s,-dx*s+dy*c,dockExitMargin,cellHalf,pose.heading);
}

function protectedPoint(map:Revision,pose:Pose) {
  return map.annotations.some(zone=>zone.kind==='keep-out'&&(inside(pose,zone.vertices)||zone.vertices.some((a,i)=>{
    const b=zone.vertices[(i+1)%zone.vertices.length],dx=b.x-a.x,dy=b.y-a.y;
    const length=dx*dx+dy*dy;
    const f=length?Math.min(1,Math.max(0,((pose.x-a.x)*dx+(pose.y-a.y)*dy)/length)):0;
    return Math.hypot(pose.x-a.x-f*dx,pose.y-a.y-f*dy)<=chassisRadius+dockExitMargin;
  })));
}

export function dockExitClear(map:Revision,sweep:Pose[]) {
  const {origin,resolution,width,height,cells}=map.grid;
  const radius=Math.ceil((chassisRadius+dockExitMargin)/resolution)+1;
  return sweep.every(pose=>{
    if(protectedPoint(map,pose))return false;
    const col=Math.floor((pose.x-origin.x)/resolution),row=Math.floor((pose.y-origin.y)/resolution);
    for(let y=row-radius;y<=row+radius;y++)for(let x=col-radius;x<=col+radius;x++){
      if(x>=0&&y>=0&&x<width&&y<height&&cells[y*width+x]===0)continue;
      if(inExitFootprint(pose,origin.x+(x+.5)*resolution,origin.y+(y+.5)*resolution,resolution/2))return false;
    }
    return true;
  });
}

export function planDockExit(map:Revision,start:Pose) {
  for(const distance of [.06,.08,.04,.10,.12,.16]){
    const retreat={distance},back=exitPose(start,retreat);
    if(!dockExitClear(map,exitSweep(start,withStoppingRoom(retreat))))continue;
    if(segmentFree(map,back,back,.04))return [back];
    for(const turn of [.35,-.35,.55,-.55,.75,-.75,1,-1,1.3,-1.3]){
      const pivot={turn},facing=exitPose(back,pivot);
      if(!dockExitClear(map,exitSweep(back,withStoppingRoom(pivot))))continue;
      for(const distance of [.16,.24,.32,.40]){
        const leave={distance},end=exitPose(facing,leave);
        if(segmentFree(map,end,end,.04)&&dockExitClear(map,exitSweep(facing,withStoppingRoom(leave))))return [back,facing,end];
      }
    }
  }
  return null;
}
