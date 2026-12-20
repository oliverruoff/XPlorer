import type {Pose, Revision} from './schema.ts';
import {navigationRadius} from './chassis.ts';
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

export function navigationGrid(map:Revision,extra=0) {
  const {width,height,resolution,origin,cells}=map.grid;
  const cell=({x,y}:Point)=>{
    const col=Math.floor((x-origin.x)/resolution),row=Math.floor((y-origin.y)/resolution);
    return col>=0&&row>=0&&col<width&&row<height?row*width+col:-1;
  };
  const center=(id:number)=>({x:origin.x+(id%width+.5)*resolution,y:origin.y+(Math.floor(id/width)+.5)*resolution});
  const keepOut=map.annotations.filter(a=>a.kind==='keep-out');
  const clearanceRadius=navigationRadius+Math.max(0,extra);
  const radius=Math.ceil(clearanceRadius/resolution);
  const offsets:Point[]=[];
  for(let y=-radius;y<=radius;y++) for(let x=-radius;x<=radius;x++) {
    const gap=Math.hypot(Math.max(0,Math.abs(x)-.5),Math.max(0,Math.abs(y)-.5))*resolution;
    if(gap<clearanceRadius-1e-9) offsets.push({x,y});
  }
  const checked=new Map<number,boolean>();
  const free=(id:number)=>{
    if(id<0||id>=cells.length) return false;
    const cached=checked.get(id);
    if(cached!==undefined) return cached;
    const col=id%width, row=Math.floor(id/width);
    const clear=offsets.every(({x:dx,y:dy})=>{
      if(col+dx<0||col+dx>=width||row+dy<0||row+dy>=height) return false;
      const check=id+dy*width+dx;
      return cells[check]===0&&!keepOut.some(zone=>inside(center(check),zone.vertices));
    });
    checked.set(id,clear);
    return clear;
  };
  const segment=(from:Point,to:Point)=>{
    const steps=Math.max(1,Math.ceil(Math.hypot(to.x-from.x,to.y-from.y)/(resolution/2)));
    for(let i=0;i<=steps;i++) {
      if(!free(cell({x:from.x+(to.x-from.x)*i/steps,y:from.y+(to.y-from.y)*i/steps}))) return false;
    }
    return true;
  };
  return {cell,center,free,segment};
}

export function segmentFree(map:Revision,from:Point,to:Point,extra=0) {
  return navigationGrid(map,extra).segment(from,to);
}

export function dockSegmentFree(map:Revision,from:Point,to:Pose) {
  const {origin,resolution,width,height,cells}=map.grid;
  const c=Math.cos(to.heading),s=Math.sin(to.heading);
  const x=(from.x+to.x)/2,y=(from.y+to.y)/2;
  const dx=to.x-from.x,dy=to.y-from.y;
  const halfLength=navigationRadius+Math.abs(dx*c+dy*s)/2;
  const halfWidth=navigationRadius+Math.abs(-dx*s+dy*c)/2;
  const extentX=Math.abs(c)*halfLength+Math.abs(s)*halfWidth;
  const extentY=Math.abs(s)*halfLength+Math.abs(c)*halfWidth;
  const minCol=Math.floor((x-extentX-origin.x)/resolution+1e-8);
  const maxCol=Math.ceil((x+extentX-origin.x)/resolution-1e-8)-1;
  const minRow=Math.floor((y-extentY-origin.y)/resolution+1e-8);
  const maxRow=Math.ceil((y+extentY-origin.y)/resolution-1e-8)-1;
  if(minCol<0||minRow<0||maxCol>=width||maxRow>=height)return false;
  const keepOut=map.annotations.filter(zone=>zone.kind==='keep-out');
  // Test intersection against grid cells in both axes of the swept rectangle.
  const cellReach=(Math.abs(c)+Math.abs(s))*resolution/2;
  for(let row=minRow;row<=maxRow;row++)for(let col=minCol;col<=maxCol;col++){
    const center={x:origin.x+(col+.5)*resolution,y:origin.y+(row+.5)*resolution};
    const offsetX=center.x-x,offsetY=center.y-y;
    if(Math.abs(offsetX*c+offsetY*s)>=halfLength+cellReach-1e-9||
      Math.abs(-offsetX*s+offsetY*c)>=halfWidth+cellReach-1e-9)continue;
    if(cells[row*width+col]!==0||keepOut.some(zone=>inside(center,zone.vertices)))return false;
  }
  return true;
}

export function smoothPath(map:Revision,start:Pose,path:Pose[],extra=0) {
  const {segment}=navigationGrid(map,extra);
  const waypoints:Pose[]=[];
  let from=start;
  for(let index=0;index<path.length;) {
    let next=path.length-1;
    while(next>index&&!segment(from,path[next])) next--;
    from=path[next];
    waypoints.push(from);
    index=next+1;
  }
  return waypoints;
}

export function route(map:Revision,start:Pose,goal:(p:Point)=>boolean,extra=0):Pose[]|undefined {
  const {width,cells}=map.grid;
  const {cell,center,free}=navigationGrid(map,extra);
  const initial=cell(start);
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
