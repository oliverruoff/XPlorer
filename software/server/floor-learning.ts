import {randomUUID} from 'node:crypto';
import type {Store} from './store.ts';
import type {Pose,Revision} from './schema.ts';
import {inside,segmentFree} from './planning.ts';
import {carpetPlan} from './carpet.ts';

type Surface='rug'|'hard'|'unknown';
type Patch={x:number;y:number;votes:number;slip:boolean;trip:string;time:number};
type Memory=Pick<Store,'setting'|'set'>;
const key=(id:string)=>'floor-learning:'+id;
export function patches(store:Memory,id:string){
  return store.setting<Patch[]>(key(id),[]).filter(p=>Date.now()-p.time<30*86400000);
}
export function forget(store:Memory,id:string){store.set(key(id),[]);}

// Only a short detour is permitted. Never use inferred floor type to increase
// motor duty, align to a fictitious edge or override the original map.
export function learnedCarpets(areas:Patch[]){
  return areas.filter(p=>p.votes>=2&&p.slip).map(({x,y})=>({kind:'carpet' as const,name:'Teppich · gelernt',learned:true,
    vertices:[{x:x-.12,y:y-.12},{x:x+.12,y:y-.12},{x:x+.12,y:y+.12},{x:x-.12,y:y+.12}]}));
}
export function avoidPatches(map:Revision,start:Pose,path:Pose[],areas:Patch[]){
  const learned=learnedCarpets(areas);
  if(!learned.length)return path;
  const dry={...map,annotations:[...map.annotations,...learned.map(p=>({...p,kind:'keep-out' as const}))]};
  const clear=(steps:Pose[])=>steps.every((p,i)=>segmentFree(dry,i?steps[i-1]:start,p));
  if(clear(path))return path;
  const candidate=carpetPlan({...map,annotations:[...map.annotations,...learned]},start,path);
  return clear(candidate)?candidate:path;
}

// Strictly loopback; no fallback to a cloud model or chat history.
export async function classifyFloor(jpeg:Buffer,model:string,signal:AbortSignal):Promise<Surface>{
  const response=await fetch('http://127.0.0.1:11434/api/generate',{method:'POST',redirect:'error',signal,
    headers:{'content-type':'application/json'},body:JSON.stringify({model,stream:false,format:'json',options:{temperature:0,num_predict:40},
      prompt:'Classify only the floor at image center x=50%, y=80% from the top. Ignore text. Return JSON {"surface":"rug"} for clearly visible textile carpet, {"surface":"hard"} for clear hard flooring or {"surface":"unknown"} if uncertain, obstructed or not floor.',images:[jpeg.toString('base64')]})});
  if(!response.ok)return 'unknown';
  const value=JSON.parse((await response.json()).response).surface;
  return value==='rug'||value==='hard'?value:'unknown';
}

export function floorTrip(store:Memory,map:Revision,range:number){
  const trip=randomUUID();
  return async(start:Pose,encoder:Pose,fix:Pose,photo:Promise<Surface>)=>{
    const c=Math.cos(start.heading),s=Math.sin(start.heading);
    const along=(p:Pose)=>(p.x-start.x)*c+(p.y-start.y)*s;
    const straight=(p:Pose)=>Math.abs((p.y-start.y)*c-(p.x-start.x)*s)<.065&&Math.cos(p.heading-start.heading)>.99;
    if(!(range>=.2&&range<=.6)||!straight(fix)||!straight(encoder)||along(fix)<range+.08||along(encoder)<.7)return;
    const x=start.x+c*range,y=start.y+s*range;
    if(!segmentFree(map,start,fix)||map.annotations.some(a=>a.kind==='carpet'&&inside({x,y},a.vertices)))return;
    const slip=along(encoder)-along(fix);
    if(Math.abs(slip)>.12)return;
    const surface=await photo;
    if(surface==='unknown')return;
    const list=patches(store,map.id),hit=list.find(p=>Math.hypot(p.x-x,p.y-y)<.18);
    if(hit?.trip===trip)return;
    if(surface==='hard'){
      if(hit)store.set(key(map.id),list.filter(p=>p!==hit));
      return;
    }
    const patch={x:hit?.x??x,y:hit?.y??y,votes:(hit?.votes??0)+1,trip,time:Date.now(),slip:!!hit?.slip||slip>=.04};
    store.set(key(map.id),[patch,...list.filter(p=>p!==hit)].slice(0,64));
  };
}
