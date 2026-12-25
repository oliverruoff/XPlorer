import {clearance,navigationRadius,lidarBehindAxle as offset} from './chassis.ts';
import {inside} from './planning.ts';
import type {Pose,Revision} from './schema.ts';

const wrap=(a:number)=>Math.atan2(Math.sin(a),Math.cos(a));
// Clearance is measured to the actual edge of the occupied grid square, not
// to the centre of the robot's current cell. Include unknown space and zones.
export function localSpace(map:Revision,p:Pose){
  const {width,height,resolution:r,origin,cells}=map.grid;
  const col=Math.floor((p.x-origin.x)/r),row=Math.floor((p.y-origin.y)/r);
  const zones=map.annotations.filter(a=>a.kind==='keep-out');
  const nearby:{x:number;y:number}[]=[];
  const n=Math.ceil(.66/r);
  for(let y=row-n;y<=row+n;y++)for(let x=col-n;x<=col+n;x++){
    const u=origin.x+(x+.5)*r,v=origin.y+(y+.5)*r;
    if(x>=0&&x<width&&y>=0&&y<height&&cells[y*width+x]===0&&!zones.some(z=>inside({x:u,y:v},z.vertices)))continue;
    nearby.push({x:u-p.x,y:v-p.y});
  }
  const ax=offset*Math.cos(p.heading),ay=offset*Math.sin(p.heading);
  const bodyRadius=navigationRadius-clearance;
  const gap=(x:number,y:number)=>{
    let best=.36**2;
    for(const point of nearby){
      const dx=Math.max(0,Math.abs(point.x-x)-r/2),dy=Math.max(0,Math.abs(point.y-y)-r/2);
      best=Math.min(best,dx*dx+dy*dy);
    }
    return Math.sqrt(best)-bodyRadius;
  };
  function steering(bearing:number,remaining:number){
    if(remaining<.14||nearby.length===0)return bearing;
    const reach=Math.min(.35,remaining),current=gap(0,0);
    let best=Infinity,chosen=bearing;
    for(const delta of [0,.08,-.08,.16,-.16,.24,-.24,.32,-.32,.40,-.40]){
      const h=bearing+delta,dx=Math.cos(h),dy=Math.sin(h);
      const change=wrap(h-p.heading);
      let min=.36;
      for(let j=1;j<=3;j++){
        const a=p.heading+change*j/3;
        min=Math.min(min,gap(ax-offset*Math.cos(a),ay-offset*Math.sin(a)));
      }
      let score=Math.abs(delta)*.55+.05*Math.abs(change);
      for(let j=1;j<=4;j++){
        const d=reach*j/4-offset;
        const g=gap(ax+d*dx,ay+d*dy);
        min=Math.min(min,g);
        score+=Math.max(0,.085-g)**2*20;
      }
      if(min<Math.min(.04,current-.002))score+=2;
      if(min<clearance+.008)score+=5;
      if(score<best){best=score;chosen=h;}
      if(delta===0&&min>=.085)break;
    }
    return chosen;
  }
  // Check a conservative short command horizon, including the LiDAR's swing
  // around the axle. A stop is always permitted.
  function clear(left:number,right:number){
    if((!left&&!right)||!nearby.length)return true;
    // At 132 mm/s a pivot sweeps about 0.8 rad over a stale-scan
    // interval plus braking. Keep the angular sampling step at 0.08 rad.
    const steps=left*right<0?10:4;
    for(let i=1;i<=steps;i++){
      const a=p.heading+Math.sign(right-left)*.08*i;
      const d=(left===right?Math.sign(left)*.045*i/steps:0)-offset;
      if(gap(ax+d*Math.cos(a),ay+d*Math.sin(a))<clearance-1e-9)return false;
    }
    return true;
  }
  // The rear of the robot swings outward. A longer turn can be the only
  // safe way to align next to a wall. Check the complete arc in advance.
  function alignment(delta:number){
    const sweep=(angle:number)=>{
      const n=Math.ceil(Math.abs(angle)/.12);
      let min=Infinity;
      for(let i=1;i<=n;i++){
        const a=p.heading+angle*i/n;
        min=Math.min(min,gap(ax-offset*Math.cos(a),ay-offset*Math.sin(a)));
      }
      return min;
    };
    const other=delta-Math.sign(delta)*Math.PI*2;
    return Math.abs(delta)>.12&&sweep(delta)<.035&&sweep(other)>.04?other:delta;
  }
  return {steering,clear,alignment,openDisk:()=>gap(0,0)+bodyRadius>=.36};
}
