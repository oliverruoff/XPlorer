import type {Pose,Revision} from './schema.ts';
import type {Store} from './store.ts';
import {navigationGrid,segmentFree} from './planning.ts';
import {corridor} from './corridor.ts';

// Unequal commands are raw PWM on the bridge. Use the measured normal
// profile on the inside and fast on the outside, never scale the inside down.
export function bend(error:number):[number,number] {return error>0?[163,133]:[176,113];}
export function wheelFault(a:{left:number;right:number},b:{left:number;right:number}){
  const l=Math.abs((b.left-a.left)|0),r=Math.abs((b.right-a.right)|0);
  return Math.min(l,r)<Math.max(3,.45*Math.max(l,r));
}
const advance=(p:Pose,d:number,h=p.heading)=>({x:p.x+d*Math.cos(h),y:p.y+d*Math.sin(h),heading:h});
// Detect opposing jambs, not just a single wall. Only insert a straight
// approach when all new legs are free, including the exit to the old target.
export function doorway(map:Revision,start:Pose,end:Pose){
  const grid=navigationGrid(map),wide=navigationGrid(map,.16);
  const h=Math.atan2(end.y-start.y,end.x-start.x),length=Math.hypot(end.x-start.x,end.y-start.y);
  for(let d=.42;d<length-.32;d+=.05){
    const p=advance(start,d,h);
    if(wide.free(wide.cell(p)))continue;
    const room=(sign:number)=>{for(let s=.025;s<=.32;s+=.025)if(!grid.free(grid.cell(advance(p,s,h+sign*Math.PI/2))))return s;return .35;};
    const a=room(1),b=room(-1);
    if(Math.max(a,b)>.3)continue;
    const mid=advance(p,(a-b)/2,h+Math.PI/2),entry=advance(mid,-.28,h),exit=advance(mid,.28,h);
    if(wide.free(wide.cell(entry))&&wide.free(wide.cell(exit))&&grid.segment(start,entry)&&grid.segment(entry,exit)&&grid.segment(exit,end))return [entry,exit];
  }
  return [];
}
export function preview(map:Revision,p:Pose,target:Pose,next?:Pose){
  const len=Math.hypot(target.x-p.x,target.y-p.y),h=Math.atan2(target.y-p.y,target.x-p.x);
  const sharp=next&&len<.68&&Math.cos(Math.atan2(next.y-target.y,next.x-target.x)-h)<.84;
  const narrow=!segmentFree(map,p,advance(p,Math.min(len,.58),h),.09);
  return {brake:!!sharp&&!narrow,narrow,ahead:advance(p,.48)};
}

type Cell={x:number;y:number;delay:number;time:number};
export function tripMemory(store:Store,map:Revision){
  const key='travel:'+map.id,now=Date.now();
  const history=store.setting<Cell[]>(key,[]).filter(c=>now-c.time<30*86400000);
  const samples=new Map<string,Cell>();
  let last:Pose|undefined,since=0;
  return {
    sample(p:Pose,t:number,blocked=false){
      if(!last){last=p;since=t;return;}
      if(!blocked&&Math.hypot(last.x-p.x,last.y-p.y)<.2)return;
      const x=Math.round(last.x*3)/3,y=Math.round(last.y*3)/3,id=`${x}:${y}`;
      const delay=blocked?4:Math.min(4,Math.max(0,(t-since)/1000-1));
      if(delay>=(samples.get(id)?.delay??0))samples.set(id,{x,y,delay,time:now});
      last=p;since=t;
    },
    save(){
      for(const s of samples.values()){
        const i=history.findIndex(c=>c.x===s.x&&c.y===s.y);
        if(i>=0)s.delay=.6*history.splice(i,1)[0].delay+.4*s.delay;
        history.push(s);
      }
      store.set(key,history.slice(-256));
    },
    plan(start:Pose,path:Pose[]){
      const hot=history.filter(c=>c.delay>1.2),goal=path.at(-1);
      if(!goal||!hot.length)return path;
      const penalty=(p:Pose)=>hot.reduce((v,c)=>Math.max(v,c.delay*Math.max(0,1-Math.hypot(c.x-p.x,c.y-p.y)/.45)),0);
      return corridor(map,start,goal,.22,penalty)??path;
    }
  };
}
