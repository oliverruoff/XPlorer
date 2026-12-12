import {inside,route,segmentFree,smoothPath} from './planning.ts';
import type {Pose,Revision} from './schema.ts';

type XY=Pick<Pose,'x'|'y'>;
const distance=(a:XY,b:XY)=>Math.hypot(a.x-b.x,a.y-b.y);
const cross=(x:number,y:number,u:number,v:number)=>x*v-y*u;
function length(start:Pose,path:Pose[]){return path.reduce((s,p,i)=>s+distance(i?path[i-1]:start,p),0);}

// A rug is traversable, unlike a keep-out zone. Try a short dry route first.
// Otherwise align before the edge and clear it before the next turn.
export function carpetPlan(map:Revision,start:Pose,path:Pose[]){
  const rugs=map.annotations.filter(a=>a.kind==='carpet');
  const goal=path.at(-1);
  if(!goal||!rugs.length)return path;
  const dry:Revision={...map,annotations:map.annotations.map(a=>a.kind==='carpet'?{...a,kind:'keep-out' as const}:a)};
  const clear=(m:Revision,steps:Pose[])=>steps.every((p,i)=>segmentFree(m,i?steps[i-1]:start,p));
  if(clear(dry,path))return path;
  if(!rugs.some(r=>inside(start,r.vertices)||inside(goal,r.vertices))){
    const steps=route(dry,start,p=>distance(p,goal)<=map.grid.resolution*Math.SQRT1_2,.06);
    if(steps){
      const detour=smoothPath(dry,start,[...steps,goal],.06);
      if(length(start,detour)<=length(start,path)*1.45&&clear(dry,detour))return detour;
    }
  }
  const out:Pose[]=[];
  for(const [i,b] of path.entries()){
    const a=i?path[i-1]:start,dx=b.x-a.x,dy=b.y-a.y;
    const gates:{t:number;before:Pose;after:Pose}[]=[];
    for(const {vertices} of rugs)for(const [j,c] of vertices.entries()){
      const d=vertices[(j+1)%vertices.length],ex=d.x-c.x,ey=d.y-c.y,size=Math.hypot(ex,ey);
      const den=cross(dx,dy,ex,ey);if(Math.abs(den)<1e-8)continue;
      const t=cross(c.x-a.x,c.y-a.y,ex,ey)/den,u=cross(c.x-a.x,c.y-a.y,dx,dy)/den;
      if(t<=0||t>=1||u<0||u>=1)continue;
      const x=a.x+t*dx,y=a.y+t*dy,nx=Math.sign(den)*ey/size,ny=-Math.sign(den)*ex/size;
      const at=(s:number)=>({x:x+s*nx,y:y+s*ny,heading:Math.atan2(ny,nx)});
      if(!inside(at(.01),vertices)||inside(at(-.01),vertices))continue;
      if(Math.abs(den)/size/distance(a,b)>=Math.cos(.15))continue;
      const before=at(-.38),after=at(.32);
      if(!inside(after,vertices)||inside(before,vertices)||t*distance(a,b)<.38||(1-t)*distance(a,b)<.32)continue;
      gates.push({t,before,after});
    }
    for(const gate of gates.sort((a,b)=>a.t-b.t))out.push(gate.before,gate.after);
    out.push(b);
  }
  return out.length>path.length&&clear(map,out)&&length(start,out)<=length(start,path)*1.6?out:path;
}
