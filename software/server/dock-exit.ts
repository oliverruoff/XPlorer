import {chassisRadius,inChassis,lidarBehindAxle} from './chassis.ts';
import {inside,segmentFree} from './planning.ts';
import type {Pose,Revision} from './schema.ts';

export type DockExitStep={distance:number}|{turn:number};
export const dockExitMargin=.004;
export const wrapDockAngle=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));

export function checkDockReverseTrack(back:number,lateral:number,heading:number) {
  if(Math.abs(lateral)>.035||Math.abs(heading)>.18||back<-.01)
    throw Error('Ausfahrt: Abweichung zu groß für eine sichere Spurkorrektur.');
}

export function dockReverseDuty(back:number,lateral:number,heading:number):[number,number] {
  // This exit has wheel odometry only. Keep both wheels reversing and limit
  // the correction to a narrow corridor around the original track.
  checkDockReverseTrack(back,lateral,heading);
  const correcting=Math.abs(lateral)>.012||Math.abs(heading)>.06;
  const speed=back<.025?108:back>.33||correcting?65:95;
  const targetHeading=Math.max(-.14,Math.min(.14,Math.atan2(lateral,.16)));
  const trim=Math.round(Math.max(-24,Math.min(24,170*(targetHeading-heading))));
  return [-speed-trim,-speed+trim];
}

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

export function dockEntrySweep(start:Pose,target:Pose) {
  const headingDelta=wrapDockAngle(target.heading-start.heading);
  const count=Math.max(1,Math.ceil(Math.hypot(target.x-start.x,target.y-start.y)/.008),Math.ceil(Math.abs(headingDelta)/.035));
  return Array.from({length:count+1},(_,i)=>{
    const fraction=i/count;
    return {x:start.x+(target.x-start.x)*fraction,y:start.y+(target.y-start.y)*fraction,
      heading:wrapDockAngle(start.heading+headingDelta*fraction)};
  });
}

export function inExitFootprint(pose:Pose,x:number,y:number,cellHalf=0) {
  const dx=x-pose.x,dy=y-pose.y;
  const radius=(chassisRadius+dockExitMargin)/Math.cos(Math.PI/16)+cellHalf*Math.SQRT2;
  if(dx*dx+dy*dy>radius*radius)return false;
  const c=Math.cos(pose.heading),s=Math.sin(pose.heading);
  return inChassis(dx*c+dy*s,-dx*s+dy*c,dockExitMargin,cellHalf,pose.heading);
}

export function protectedPoint(map:Revision,pose:Pose) {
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

// Resolve only occupied edge pixels seen through by fresh LiDAR rays. Keep
// unknown space, protected zones and the persistent map unchanged.
export function dockLaneMap(map:Revision,start:Pose,scan:import('./hardware.ts').ScanSample|null,now=Date.now()) {
  if(!scan||scan.yaw===null||now-scan.observedAt>300||now<scan.observedAt)return map;
  const {origin,width,height,resolution:r}=map.grid,cells=map.grid.cells.slice();
  const c=Math.cos(start.heading),s=Math.sin(start.heading);
  const col=Math.floor((start.x-origin.x)/r),row=Math.floor((start.y-origin.y)/r),n=Math.ceil(.65/r);
  for(let j=Math.max(0,row-n);j<=Math.min(height-1,row+n);j++)for(let i=Math.max(0,col-n);i<=Math.min(width-1,col+n);i++){
    const id=j*width+i;
    if(cells[id]!==100)continue;
    const dx=origin.x+(i+.5)*r-start.x,dy=origin.y+(j+.5)*r-start.y;
    const x=dx*c+dy*s,y=dy*c-dx*s;
    if(x>0||x<-.56||Math.abs(y)>.17||Math.abs(y)<.13)continue;
    const bin=Math.round((Math.atan2(y,x)-scan.yaw)*180/Math.PI)+180;
    const limit=Math.hypot(x,y)+.005;
    if([-1,0,1].every(k=>(scan.ranges[(bin+k+720)%360]??0)>limit))cells[id]=0;
  }
  return {...map,grid:{...map.grid,cells}};
}

// On a failed contact approach the charging face can already overlap a
// raster cell of the stationary footprint. A straight retreat leaves that
// face behind; don't treat it as newly traversed space.
export function dockRetryLane(map:Revision,start:Pose) {
  const {origin,width,height,resolution,cells}=map.grid;
  const col=Math.floor((start.x-origin.x)/resolution),row=Math.floor((start.y-origin.y)/resolution);
  const radius=Math.ceil((chassisRadius+dockExitMargin)/resolution)+1;
  const next=cells.slice();
  for(let y=Math.max(0,row-radius);y<=Math.min(height-1,row+radius);y++){
    for(let x=Math.max(0,col-radius);x<=Math.min(width-1,col+radius);x++){
      const id=y*width+x;
      const px=origin.x+(x+.5)*resolution,py=origin.y+(y+.5)*resolution;
      const forward=(px-start.x)*Math.cos(start.heading)+(py-start.y)*Math.sin(start.heading);
      if(cells[id]===100&&forward>resolution&&inExitFootprint(start,px,py,resolution/2))next[id]=0;
    }
  }
  return {...map,grid:{...map.grid,cells:next}};
}

export function planDockExit(map:Revision,start:Pose) {
  const retreat={distance:.40},back=exitPose(start,retreat);
  return dockExitClear(map,exitSweep(start,withStoppingRoom(retreat)))&&segmentFree(map,back,back)?[back]:null;
}
