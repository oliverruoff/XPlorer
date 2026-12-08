import type {Pose, Revision} from './schema.ts';
import {chassisRadius,clearance} from './chassis.ts';
type Point = Pick<Pose,'x'|'y'>;
export function mapCell({origin,resolution,width,height,cells}:Revision['grid'],point:Point) {
  const col=Math.floor((point.x-origin.x)/resolution),row=Math.floor((point.y-origin.y)/resolution);
  return col>=0&&col<width&&row>=0&&row<height?cells[row*width+col]:null;
}
export function inside(p:Point,vertices:Point[]) {
  let matches=false;
  for(let i=0,j=vertices.length-1;i<vertices.length;j=i++) {
    const a=vertices[i], b=vertices[j];
    if ((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) matches=!matches;
  }
  return matches;
}

export function route(map:Revision,start:Pose,goal:(p:Point)=>boolean):Pose[]|undefined {
  const {width,height,resolution,origin,cells}=map.grid;
  const x=Math.floor((start.x-origin.x)/resolution), y=Math.floor((start.y-origin.y)/resolution);
  if(x<0||y<0||x>=width||y>=height) return;
  const center=(id:number)=>({x:origin.x+(id%width+.5)*resolution,y:origin.y+(Math.floor(id/width)+.5)*resolution});
  const keepOut=map.annotations.filter(a=>a.kind==='keep-out');
  const clearanceRadius=chassisRadius+clearance;
  const radius=Math.ceil(clearanceRadius/resolution);
  const free=(id:number)=>{
    const col=id%width, row=Math.floor(id/width);
    for(let dy=-radius;dy<=radius;dy++) for(let dx=-radius;dx<=radius;dx++) {
      const gap=Math.hypot(Math.max(0,Math.abs(dx)-.5),Math.max(0,Math.abs(dy)-.5))*resolution;
      if(gap>clearanceRadius) continue;
      if(col+dx<0||col+dx>=width||row+dy<0||row+dy>=height) return false;
      const check=id+dy*width+dx;
      if(cells[check]!==0||keepOut.some(zone=>inside(center(check),zone.vertices))) return false;
    }
    return true;
  };
  const initial=y*width+x;
  if(!free(initial)) return;
  const queue=[initial], previous=new Map<number,number>([[initial,-1]]);
  for(let i=0;i<queue.length;i++) {
    const id=queue[i];
    if(goal(center(id))) {
      const path:Pose[]=[];
      for(let j=id;j!==initial;j=previous.get(j)!) path.push({...center(j),heading:0});
      return path.reverse();
    }
    for(const next of [id-width,id+width,id%width>0?id-1:-1,id%width<width-1?id+1:-1]) {
      if(next<0||next>=cells.length||previous.has(next)||!free(next)) continue;
      previous.set(next,id);
      queue.push(next);
    }
  }
}

export function demoGrid() {
  const width=60,height=42,resolution=.1;
  return {width,height,resolution,origin:{x:-3,y:-2.1},cells:Array.from({length:width*height},(_,i)=>{
    const x=i%width,y=Math.floor(i/width);
    return x===0||x===width-1||y===0||y===height-1||(x===36&&(y<17||y>25))?100:0;
  })};
}
