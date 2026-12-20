import {inside,navigationGrid,segmentFree} from './planning.ts';
import {navigationRadius} from './chassis.ts';
import type {Pose,Revision} from './schema.ts';

// Search the safe cells, but prefer the middle of openings over grazing corners.
// A second pass prices straight lines and stops, not just the grid step count.
export function corridor(map:Revision,start:Pose,goal:Pose,reserve=.22):Pose[]|undefined {
  const search=searchCorridor(map,start,goal,reserve);
  for(;;){
    const step=search.next();
    if(step.done)return step.value;
  }
}

// The route controller owns this map until the next scan update. Allow motor
// refresh, sensor I/O and cancellation to run while searching the same grid.
export async function replanCorridor(map:Revision,start:Pose,goal:Pose,reserve:number,signal:AbortSignal){
  const search=searchCorridor(map,start,goal,reserve);
  for(;;){
    signal.throwIfAborted();
    const until=performance.now()+6;
    do{
      const step=search.next();
      if(step.done)return step.value;
    }while(performance.now()<until);
    await new Promise<void>(resolve=>setImmediate(resolve));
  }
}

function* searchCorridor(map:Revision,start:Pose,goal:Pose,reserve:number):Generator<void,Pose[]|undefined> {
  const {cells,width:w,height:h,resolution:r,origin:o}=map.grid;
  if(segmentFree(map,start,goal,.16))return [goal];
  const cell=(p:Pose)=>{
    const x=Math.floor((p.x-o.x)/r),y=Math.floor((p.y-o.y)/r);
    return x<0||x>=w||y<0||y>=h?-1:y*w+x;
  };
  const center=(i:number)=>({x:o.x+(i%w+.5)*r,y:o.y+(Math.floor(i/w)+.5)*r,heading:0});
  const first=cell(start),last=cell(goal);
  if(first<0||last<0)return;
  const zones=map.annotations.filter(a=>a.kind==='keep-out');
  const zoneMask=new Uint8Array(cells.length);
  for(const z of zones){
    const xs=z.vertices.map(p=>(p.x-o.x)/r),ys=z.vertices.map(p=>(p.y-o.y)/r);
    const x1=Math.max(0,Math.floor(Math.min(...xs))),x2=Math.min(w-1,Math.floor(Math.max(...xs)));
    const y1=Math.max(0,Math.floor(Math.min(...ys))),y2=Math.min(h-1,Math.floor(Math.max(...ys)));
    for(let y=y1;y<=y2;y++){
      if(y%8===0)yield;
      for(let x=x1;x<=x2;x++)if(inside(center(y*w+x),z.vertices))zoneMask[y*w+x]=1;
    }
  }
  const margin=navigationRadius,radius=Math.ceil((margin+reserve)/r);
  const offsets:{x:number;y:number;gap:number}[]=[];
  for(let y=-radius;y<=radius;y++)for(let x=-radius;x<=radius;x++){
    const gap=Math.hypot(Math.max(0,Math.abs(x)-.5),Math.max(0,Math.abs(y)-.5))*r;
    if(gap<margin+reserve)offsets.push({x,y,gap});
  }
  offsets.sort((a,b)=>a.gap-b.gap);
  const costs=new Float32Array(cells.length);
  const cost=(i:number)=>{
    if(i<0||i>=cells.length)return Infinity;
    if(costs[i])return costs[i];
    const x=i%w,y=Math.floor(i/w);
    for(const d of offsets){
      const j=i+d.x+w*d.y;
      if(x+d.x<0||y+d.y<0||x+d.x>=w||y+d.y>=h||cells[j]!==0||zoneMask[j]){
        const free=d.gap-margin;
        return costs[i]=free<-1e-9?Infinity:1+5*(1-Math.max(0,free)/reserve)**3;
      }
    }
    return costs[i]=1;
  };
  if(!Number.isFinite(cost(first)+cost(last)))return;
  const g=new Float64Array(cells.length).fill(Infinity),parent=new Int32Array(cells.length).fill(-1);
  const heap:{i:number;score:number;length:number}[]=[];
  function push(i:number,length:number,prev:number){
    g[i]=length;parent[i]=prev;
    const score=length+Math.hypot(i%w-last%w,Math.floor(i/w)-Math.floor(last/w));
    let j=heap.length;
    while(j>0){const k=(j-1)>>1;if(heap[k].score<=score)break;heap[j]=heap[k];j=k;}
    heap[j]={i,score,length};
  }
  push(first,0,-1);
  let iterations=0;
  while(heap.length){
    if(++iterations%64===0)yield;
    const {i,length}=heap[0],tail=heap.pop()!;
    if(heap.length){
      let j=0;
      while(2*j+1<heap.length){
        let k=2*j+1;if(k+1<heap.length&&heap[k+1].score<heap[k].score)k++;
        if(heap[k].score>=tail.score)break;heap[j]=heap[k];j=k;
      }
      heap[j]=tail;
    }
    if(length!==g[i])continue;
    if(i===last)break;
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      if(!(dx||dy)||i%w+dx<0||i%w+dx>=w)continue;
      const j=i+dy*w+dx;
      if(j<0||j>=cells.length||g[j]<=length+1)continue;
      if(dx&&dy&&!Number.isFinite(cost(i+dx)+cost(i+dy*w)))continue;
      const next=length+(dx&&dy?Math.SQRT2:1)*(cost(i)+cost(j))*.5;
      if(next<g[j])push(j,next,i);
    }
  }
  if(!Number.isFinite(g[last]))return;
  const path=[goal];
  for(let i=parent[last];i!==first&&i>=0;i=parent[i])path.push(center(i));
  path.push(start);path.reverse();
  const best=new Float64Array(path.length).fill(Infinity),prev=new Int32Array(path.length).fill(-1);
  best[0]=0;
  for(let i=1;i<path.length;i++){
    for(let j=i-1;j>=0;j--){
      if(++iterations%128===0)yield;
      if(i-j>100&&j%10!==0)continue;
      const a=path[j],b=path[i],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
      if(best[j]+len+.23>=best[i])continue;
      const n=Math.max(1,Math.ceil(len/(r*.45)));
      let total=0;
      for(let k=0;k<=n;k++){
        const x=Math.floor((a.x+dx*k/n-o.x)/r),y=Math.floor((a.y+dy*k/n-o.y)/r);
        total+=cost(y*w+x);if(total===Infinity)break;
      }
      const score=best[j]+.23+len*total/(n+1);
      if(score<best[i]){best[i]=score;prev[i]=j;}
    }
  }
  const result=[];
  const {segment}=navigationGrid(map);
  for(let i=path.length-1;i>0;){
    if(prev[i]<0)return;
    // The cost sampler and the final footprint check use different spacing.
    // Shorten an invalid shortcut along the original A* path before giving up.
    let j=prev[i];
    while(j<i&&!segment(path[j],path[i])){
      if(++iterations%16===0)yield;
      j++;
    }
    if(j===i)return;
    result.push(path[i]);
    i=j;
  }
  return result.reverse();
}
