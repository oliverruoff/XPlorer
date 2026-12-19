import type {Pose} from '../server/schema.ts';

type Point=Pick<Pose,'x'|'y'>;
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);

// Project onto each segment so that turns and detours count towards the ETA.
export function alongRoute(points:Point[],pose:Point){
  let length=0,nearest=Infinity,along=0;
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],size=distance(a,b);
    if(!size)continue;
    const dx=b.x-a.x,dy=b.y-a.y;
    const t=Math.max(0,Math.min(1,((pose.x-a.x)*dx+(pose.y-a.y)*dy)/(size*size)));
    const gap=Math.hypot(pose.x-a.x-t*dx,pose.y-a.y-t*dy);
    if(gap<nearest){nearest=gap;along=length+t*size}
    length+=size;
  }
  return {length,along};
}

export function tripTracker(simulated:boolean){
  let key='',offset=0,travelled=0,elapsed=0,observed=0,last:number|null=null;
  return (points:Point[],pose:Point|null,now:number,running:boolean)=>{
    if(!pose||points.length<2){last=null;return null}
    const route=JSON.stringify(points);
    const {length,along}=alongRoute(points,pose);
    const changed=key!==route;
    if(changed){
      // Replanning replaces the path with one beginning at the current pose.
      offset=travelled;
      key=route;
    }
    const next=offset+along;
    if(last!==null&&running&&!changed){
      elapsed+=(now-last)/1000;
      observed+=next-travelled;
    }
    last=running?now:null;
    travelled=next;
    const remaining=Math.max(0,length-along);
    // Seed with a few seconds of typical speed until we have enough measurements.
    const speed=Math.max(.025,(Math.max(0,observed)+4*(simulated?1:.15))/(elapsed+4));
    return {percent:Math.min(99,Math.round(100*travelled/(offset+length||1))),
      remaining,seconds:Math.max(1,Math.ceil(remaining/speed))};
  };
}
