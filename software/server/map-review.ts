import {navigationGrid} from './planning.ts';
import {chassisRadius,clearance} from './chassis.ts';
import type {Pose,Revision} from './schema.ts';

export type Review={id:string;first:number;x:number;y:number;added:number[];cleared:number[];status:string};
export const minimumGap=30*60_000;
export function confirmed(review:Review,pose:Pose,stable:number[],cleared:number[],now:number){
  if(now-review.first<minimumGap||Math.hypot(pose.x-review.x,pose.y-review.y)<.4)return false;
  const occupied=new Set(stable),empty=new Set(cleared);
  return review.added.every(i=>occupied.has(i))&&review.cleared.every(i=>empty.has(i));
}

// A short span between opposing jambs is a possible door even when a second
// entrance keeps all named rooms reachable. Unknown cells are not open space.
function doorway(base:Revision,ids:number[]){
  const {width,height,resolution:r,cells}=base.grid;
  for(const id of ids){
    const x=id%width,y=Math.floor(id/width);
    for(let k=0;k<16;k++){
      const a=k*Math.PI/16,dx=Math.cos(a),dy=Math.sin(a);
      function wall(sign:number){
        for(let d=r;d<=1.65;d+=r/2){
          const u=x+Math.round(sign*d*dx/r),v=y+Math.round(sign*d*dy/r);
          if(u<0||v<0||u>=width||v>=height||cells[v*width+u]!==0)return d;
        }
        return Infinity;
      }
      const left=wall(-1),right=wall(1);
      if(left+right<=1.65&&Math.min(left,right)>=.18)return true;
    }
  }
  return false;
}

// Fail closed: verify a local bypass around every newly lost navigable cell
// using the same chassis footprint, clearance and keep-outs as the planner.
export function reviewPatch(base:Revision,added:number[],cleared:number[],learned:number[],pose:Pose){
  const {width,height,resolution:r,cells}=base.grid;
  const ids=[...added,...cleared];
  if(ids.length<3||ids.length>256||r<.025||added.some(i=>cells[i]!==0)||
    cleared.some(i=>cells[i]!==100||!learned.includes(i))||doorway(base,added))return null;
  const xs=ids.map(i=>i%width),ys=ids.map(i=>Math.floor(i/width));
  const pad=Math.ceil((chassisRadius+clearance+1)/r)+2;
  const x0=Math.max(0,Math.min(...xs)-pad),x1=Math.min(width-1,Math.max(...xs)+pad);
  const y0=Math.max(0,Math.min(...ys)-pad),y1=Math.min(height-1,Math.max(...ys)+pad);
  if((x1-x0+1)*(y1-y0+1)>12000)return null;
  // Never rely on a simultaneous removal to compensate for a blocked route.
  const next=[...cells];for(const id of added)next[id]=100;
  const before=navigationGrid(base),after=navigationGrid({...base,grid:{...base.grid,cells:next}});
  if(!after.free(after.cell(pose)))return null;
  for(const a of base.annotations){
    const point=a.kind==='room'?a.arrival:a.kind==='dock'?a.approach:a.kind==='poi'?a.center:null;
    if(!point)continue;
    const i=before.cell(point);
    if(before.free(i)&&!after.free(i))return null;
    if(added.some(id=>{const p=before.center(id);return Math.hypot(p.x-point.x,p.y-point.y)<chassisRadius+clearance+(a.kind==='poi'?a.radius:.15);}))return null;
  }
  const neighbors=(i:number)=>[i-width,i+width,i-1,i+1].filter(j=>j%width>=x0&&j%width<=x1&&Math.floor(j/width)>=y0&&Math.floor(j/width)<=y1);
  const lost=new Set<number>(),rim=new Set<number>();
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    const i=y*width+x;
    if(before.free(i)&&!after.free(i))lost.add(i);
  }
  for(const i of lost)for(const j of neighbors(i))if(after.free(j))rim.add(j);
  if(lost.size){
    if(!rim.size)return null;
    const queue=[rim.values().next().value!],seen=new Set(queue);
    for(const i of queue){
      rim.delete(i);if(!rim.size)break;
      for(const j of neighbors(i))if(!seen.has(j)&&after.free(j)){seen.add(j);queue.push(j);}
    }
    if(rim.size)return null;
  }
  const plus=new Set(added),minus=new Set(cleared),rows:string[]=[];
  for(let y=y1;y>=y0;y--){
    let row='';
    for(let x=x0;x<=x1;x++){
      const i=y*width+x;
      row+=plus.has(i)?'+':minus.has(i)?'-':cells[i]===100?'#':cells[i]===0?'.':'?';
    }
    rows.push(row);
  }
  return `Cell size ${r} m. # wall, . free, ? unknown, + proposed obstacle, - removed previously learned obstacle.\n${rows.join('\n')}`;
}
