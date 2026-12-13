import clipping,{type MultiPolygon} from 'polygon-clipping';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {availableParallelism,loadavg,freemem} from 'node:os';
import {randomUUID} from 'node:crypto';
import type {Store} from './store.ts';
import type {Pose,Revision} from './schema.ts';
import {inside,segmentFree} from './planning.ts';
import {carpetPlan} from './carpet.ts';

type Surface='rug'|'hard'|'unknown';
type Reading=Surface|{surface:Surface;texture:number};
type Patch={texture?:number;consistent?:number;x:number;y:number;votes:number;slip:boolean;trip:string;time:number};
type Memory=Pick<Store,'setting'|'set'>;
const key=(id:string)=>'floor-learning:'+id;
export function patches(store:Memory,id:string){
  return store.setting<Patch[]>(key(id),[]).filter(p=>Date.now()-p.time<30*86400000);
}
export function forget(store:Memory,id:string){store.set(key(id),[]);}

// Only a short detour is permitted. Never use inferred floor type to increase
// motor duty, align to a fictitious edge or override the original map.
export function confirmedPatch(p:Patch){return (p.votes>=2&&p.slip)||(p.consistent??0)>=4;}
export function learnedCarpets(areas:Patch[]){
  const squares:MultiPolygon=areas.filter(confirmedPatch).map(({x,y})=>[[
    [x-.12,y-.12],[x+.12,y-.12],[x+.12,y+.12],[x-.12,y+.12],[x-.12,y-.12]
  ]]);
  let regions=squares;
  if(squares.length>1)try{
    const merged=clipping.union(squares);
    // Annotations cannot represent holes; never fill unobserved interiors.
    if(merged.every(p=>p.length===1))regions=merged;
  }catch{/* Degenerate geometry: retain the original patches. */}
  return regions.map(([ring])=>({kind:'carpet' as const,name:'Teppich · gelernt',learned:true,
    vertices:ring.slice(0,-1).map(([x,y])=>({x,y}))}));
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

export function floorCapacity(){
  return loadavg()[0]<availableParallelism()*.8&&freemem()>256*1024**2;
}
const worker=fileURLToPath(new URL('./floor-texture.py',import.meta.url));
export function classifyFloor(jpeg:Buffer,signal:AbortSignal):Promise<Reading>{
  return new Promise(resolve=>{
    const child=execFile('nice',['-n','15','python3',worker],{
      signal,timeout:2000,maxBuffer:4096,env:{PATH:process.env.PATH,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}
    },(err,out)=>{
      if(!err)try{
        const {surface,texture}=JSON.parse(out);
        if((surface==='rug'||surface==='hard')&&Number.isFinite(texture))return resolve({surface,texture});
      }catch{/* malformed result */}
      resolve('unknown');
    });
    child.stdin?.on('error',()=>{}).end(jpeg);
  });
}

export function floorTrip(store:Memory,map:Revision,range:number){
  const trip=randomUUID();
  return async(start:Pose,encoder:Pose,fix:Pose,photo:Promise<Reading>)=>{
    const c=Math.cos(start.heading),s=Math.sin(start.heading);
    const along=(p:Pose)=>(p.x-start.x)*c+(p.y-start.y)*s;
    const straight=(p:Pose)=>Math.abs((p.y-start.y)*c-(p.x-start.x)*s)<.065&&Math.cos(p.heading-start.heading)>.99;
    if(!(range>=.2&&range<=.6)||!straight(fix)||!straight(encoder)||along(fix)<range+.08||along(encoder)<.7)return;
    const x=start.x+c*range,y=start.y+s*range;
    if(!segmentFree(map,start,fix)||map.annotations.some(a=>a.kind==='carpet'&&inside({x,y},a.vertices)))return;
    const slip=along(encoder)-along(fix);
    if(Math.abs(slip)>.12)return;
    const reading=await photo;
    const {surface,texture}=typeof reading==='string'?{surface:reading,texture:undefined}:reading;
    if(surface==='unknown')return;
    const list=patches(store,map.id),hit=list.find(p=>Math.hypot(p.x-x,p.y-y)<.18);
    if(hit?.trip===trip)return;
    if(surface==='hard'){
      if(hit)store.set(key(map.id),list.filter(p=>p!==hit));
      return;
    }
    const consistent=texture===undefined?0:hit?.texture!==undefined&&Math.abs(hit.texture-texture)<=.12?(hit.consistent??0)+1:1;
    const patch={texture,consistent,x:hit?.x??x,y:hit?.y??y,votes:(hit?.votes??0)+1,trip,time:Date.now(),slip:!!hit?.slip||slip>=.04};
    store.set(key(map.id),[patch,...list.filter(p=>p!==hit)].slice(0,64));
  };
}
