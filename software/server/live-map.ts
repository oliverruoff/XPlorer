import type {Pose,Revision} from './schema.ts';
import type {ScanSample} from './hardware.ts';
import {inChassis,chassisRadius,clearance} from './chassis.ts';

// Session-local evidence: never overwrite the learned map or its keep-out zones.
export type Observe=(hits:Set<number>,free:Set<number>,now:number)=>void;
export type MovingBuffer=()=>{ids:number[];distance:number};
export function liveMap(base:Revision,observe?:Observe,movingBuffer?:MovingBuffer) {
  const padding:number[]=[];
  const map:Revision={...base,grid:{...base.grid,cells:[...base.grid.cells]}};
  const evidence=new Map<number,number>();
  let observedAt=-1;
  return {map,update(scan:ScanSample,pose:Pose) {
    if(scan.observedAt<=observedAt||scan.yaw===null) return false;
    observedAt=scan.observedAt;
    const {width,height,resolution,origin,cells}=map.grid;
    // Undo only the temporary planning margin, never actual occupied cells.
    for(const id of padding)cells[id]=0;
    padding.length=0;
    const cell=(x:number,y:number)=>{
      const col=Math.floor((x-origin.x)/resolution),row=Math.floor((y-origin.y)/resolution);
      return col>=0&&row>=0&&col<width&&row<height?row*width+col:-1;
    };
    const free=new Set<number>(),hits=new Set<number>();
    for(const [index,range] of scan.ranges.entries()) {
      if(range===null||!Number.isFinite(range)||range<=.20) continue;
      const local=(index-180)*Math.PI/180+scan.yaw;
      if(inChassis(range*Math.cos(local),range*Math.sin(local),.02)) continue;
      const angle=pose.heading+local,dx=Math.cos(angle),dy=Math.sin(angle);
      // Leave an uncertainty band around returns; never clear behind obstacles.
      for(let d=0;d<range-resolution;d+=resolution/3) {
        const id=cell(pose.x+d*dx,pose.y+d*dy);
        if(id>=0) free.add(id);
      }
      const x=pose.x+range*dx,y=pose.y+range*dy;
      let id=cell(x,y);
      // Sub-cell registration jitter at grazing incidence can duplicate a
      // learned wall. Associate returns only within the smaller of half a
      // cell and 25 mm, never with a cleared wall. Safety uses the raw scan.
      if(id>=0&&base.grid.cells[id]===0){
        const col=id%width,row=Math.floor(id/width);
        let best=Math.min(.025,resolution*.5)**2;
        for(let v=Math.max(0,row-1);v<=Math.min(height-1,row+1);v++)for(let u=Math.max(0,col-1);u<=Math.min(width-1,col+1);u++){
          const wall=v*width+u;
          if(base.grid.cells[wall]!==100||cells[wall]!==100)continue;
          const sx=Math.max(0,Math.abs(origin.x+(u+.5)*resolution-x)-resolution/2);
          const sy=Math.max(0,Math.abs(origin.y+(v+.5)*resolution-y)-resolution/2);
          const d=sx*sx+sy*sy;
          if(d<best){best=d;id=wall;}
        }
      }
      if(id>=0) hits.add(id);
    }
    observe?.(hits,free,observedAt);
    let changed=false;
    for(const id of free) {
      if(hits.has(id)) continue;
      const value=Math.max(-2,(evidence.get(id)??0)-1);
      evidence.set(id,value);
      if(value<=-2&&cells[id]!==0) { cells[id]=0; changed=true; }
    }
    for(const id of hits) {
      evidence.set(id,2);
      if(cells[id]!==100) { cells[id]=100; changed=true; }
    }
    // The planner already expands obstacles by chassis radius and clearance.
    // Add the remaining distance around moving returns before checking the route.
    if(movingBuffer){
      const {ids,distance}=movingBuffer();
      const radius=Math.max(0,distance-chassisRadius-clearance)/resolution;
      const n=Math.floor(radius);
      for(const id of ids){
        const x=id%width,y=Math.floor(id/width);
        for(let dy=-n;dy<=n;dy++)for(let dx=-n;dx<=n;dx++){
          if(dx*dx+dy*dy>radius*radius||x+dx<0||x+dx>=width||y+dy<0||y+dy>=height)continue;
          const i=id+dy*width+dx;
          if(cells[i]===0){padding.push(i);cells[i]=100;}
        }
      }
    }
    return changed;
  }};
}
