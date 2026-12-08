import type {Pose,Revision} from './schema.ts';
import type {ScanSample} from './hardware.ts';
import {inChassis} from './chassis.ts';

// Session-local evidence: never overwrite the learned map or its keep-out zones.
export function liveMap(base:Revision) {
  const map:Revision={...base,grid:{...base.grid,cells:[...base.grid.cells]}};
  const evidence=new Map<number,number>();
  let observedAt=-1;
  return {map,update(scan:ScanSample,pose:Pose) {
    if(scan.observedAt===observedAt||scan.yaw===null) return false;
    observedAt=scan.observedAt;
    const {width,height,resolution,origin,cells}=map.grid;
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
      const id=cell(pose.x+range*dx,pose.y+range*dy);
      if(id>=0) hits.add(id);
    }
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
    return changed;
  }};
}
