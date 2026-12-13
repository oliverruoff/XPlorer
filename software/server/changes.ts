import type {Revision} from './schema.ts';

export type Overlay={revision:string;moving:number[];recent:number[];stable:number[];cleared:number[]};
type Track={since:number;last:number;count:number;movingUntil:number};
// A missing return is not evidence of free space. Only traversing rays count.
export function changes(base:Revision){
  const {width,resolution,cells}=base.grid;
  const tracks=new Map<number,Track>();
  let previous=new Set<number>(),last=-Infinity;
  const confirmed=(t:Track)=>t.count>=30&&t.last-t.since>=60000&&t.movingUntil<t.last;
  function overlay(now:number){
    const result:Overlay={revision:base.id,moving:[],recent:[],stable:[],cleared:[]};
    if(now-last>1500)return result;
    for(const [id,t] of tracks){
      if(t.last!==last)continue;
      if(cells[id]===100){if(confirmed(t))result.cleared.push(id);}
      else if(t.movingUntil>=last)result.moving.push(id);
      else if(confirmed(t)&&cells[id]===0)result.stable.push(id);
      else result.recent.push(id);
    }
    return result;
  }
  function observe(hits:Set<number>,free:Set<number>,now:number,learning:boolean){
    if(now<=last)return;
    if(now-last>1500){tracks.clear();previous.clear();}
    const dt=(now-last)/1000;
    last=now;
    // A closer object can occlude its old position. Disappearance is useful
    // for a motion hint only, never for clearing an occupied cell.
    const displaced=[...previous].filter(id=>!hits.has(id));
    const current=new Set<number>();
    function record(id:number,moving:boolean){
      let t=tracks.get(id);
      if(!t||now-t.last>1500)t={since:now,last:now,count:0,movingUntil:0};
      if(moving)t.movingUntil=now+600;
      if(!learning||t.movingUntil>=now){t.since=now;t.count=0;}
      t.last=now;t.count++;tracks.set(id,t);
    }
    for(const id of hits){
      if(cells[id]===100){tracks.delete(id);continue;}
      current.add(id);
      // Approximate lateral/radial motion in map coordinates, not object identity.
      const moving=!previous.has(id)&&displaced.some(old=>{
        const distance=Math.hypot(id%width-old%width,Math.floor(id/width)-Math.floor(old/width))*resolution;
        return distance>=Math.max(.06,resolution)&&distance<=Math.min(.65,.09+dt*2.5);
      });
      record(id,moving);
    }
    for(const id of free)if(!hits.has(id)){
      if(cells[id]===100)record(id,false);
      else tracks.delete(id);
    }
    for(const [id,t] of tracks)if(now-t.last>1500)tracks.delete(id);
    previous=current;
  }
  function movingCells(){
    return [...previous].filter(id=>(tracks.get(id)?.movingUntil??-Infinity)>=last);
  }
  function movingNearby(x:number,y:number,distance=.40){
    const {origin}=base.grid;
    for(const id of previous){
      const t=tracks.get(id);
      if(t&&t.movingUntil>=last&&Math.hypot(origin.x+(id%width+.5)*resolution-x,origin.y+(Math.floor(id/width)+.5)*resolution-y)<=distance)return true;
    }
    return false;
  }
  return {observe,overlay,movingNearby,movingCells};
}
