import {setTimeout as delay} from 'node:timers/promises';
import {lidarBehindAxle} from './chassis.ts';
import {scanObstruction} from './navigation.ts';
import {dockExitClear,dockLaneMap,dockRetryLane,exitPose,exitSweep} from './dock-exit.ts';
import {route,segmentFree} from './planning.ts';
import type {ScanSample} from './hardware.ts';
import type {Revision} from './schema.ts';
import type {Skills} from './skills.ts';
import type {Robot} from './robot.ts';

// Explicit ground-floor assignments. A light is a hint, never a sighting.
const rooms=[
  {name:'Esszimmer',presence:'binary_sensor.esszimmer_prasenzmelder',lights:['light.esszimmer_licht']},
  {name:'Büro',presence:'binary_sensor.prasenzmelder_eg_buro_occupancy',lights:['light.eg_buro_licht']},
  {name:'Wohnzimmer',lights:['light.wohnzimmer_licht_eingang','light.wohnzimmer_kamin_licht','light.wohnzimmer_licht_4_spots']},
  {name:'Flur',lights:['light.eg_flur_licht']},
  {name:'Küche',lights:['light.kuche_licht','light.kuche_beleuchtung']}
];
export function searchMap(map:Revision){
  if(!/^(erdgeschoss|eg)(?:[ _-]v?\d+)?$/i.test(map.floor))throw Error('Suchfahrten sind nur im Erdgeschoss möglich.');
  const docks=map.annotations.filter(a=>a.kind==='dock'&&a.finalApproach);
  const dock=docks[0];
  if(docks.length!==1||dock.kind!=='dock'||!dock.recording)throw Error('Keine eindeutige Station mit aufgezeichneter Rückfahrt.');
  const targets=rooms.filter(room=>{
    const matches=map.annotations.filter(a=>a.name.toLowerCase()===room.name.toLowerCase());
    const a=matches[0];
    return matches.length===1&&a.kind==='room'&&segmentFree(map,a.arrival,a.arrival);
  });
  return {dock,targets};
}

export async function activeHints(skills:Skills,signal:AbortSignal){
  const ids=rooms.flatMap(r=>r.presence?[r.presence,...r.lights]:r.lights);
  try{
    const reply=JSON.parse(await skills.invoke({action:'run',name:'home-assistant',args:['get-states','--only',...ids]},
      AbortSignal.any([signal,AbortSignal.timeout(6000)])));
    if(reply.ok&&Array.isArray(reply.data))return new Set<string>(reply.data.filter((id:string)=>ids.includes(id)));
  }catch{signal.throwIfAborted();}
  return null;
}

export function chooseRoom(map:Revision,active:Set<string>|null,last?:string){
  const {targets}=searchMap(map);
  const choices=targets.map(r=>({name:r.name,rank:r.presence&&active?.has(r.presence)?3:
    r.lights.some(id=>active?.has(id))?2:['Wohnzimmer','Flur'].includes(r.name)?1:0}))
    .filter(r=>r.rank).sort((a,b)=>b.rank-a.rank||Number(a.name===last)-Number(b.name===last));
  const result=choices[0];
  if(!result)throw Error('Kein freies Raumziel im Erdgeschoss.');
  return {name:result.name,reason:result.rank===3?'Präsenzmelder':result.rank===2?'Licht an':
    active?'Kein Raumhinweis':'Home Assistant nicht verfügbar'};
}

export function exitFault(scan:ScanSample|null,remaining:number,now=Date.now()){
  if(!scan||scan.observedAt>now||now-scan.observedAt>300)return 'Kein aktueller LiDAR-Scan für die Ausfahrt.';
  if(remaining<=0)return scanObstruction(scan,Math.PI,undefined,1,(x,y)=>Math.hypot(x-lidarBehindAxle,y)<.22);
  return scanObstruction(scan,null,undefined,-1,(x,y)=>x<-.10&&x>-(remaining+.17)&&Math.abs(y)<.165);
}

export function checkTripMap(map:Revision,room:string,scan:ScanSample){
  const {dock,targets}=searchMap(map);
  const target=map.annotations.find(a=>a.kind==='room'&&a.name===room);
  if(!targets.some(t=>t.name===room)||target?.kind!=='room')throw Error('Raumziel nicht eindeutig.');
  const d=dock.approach, lane=dockRetryLane(dockLaneMap(map,d,scan),d);
  const pivot=exitPose(d,{distance:.4}),start=exitPose(pivot,{turn:Math.PI});
  const clear=dockExitClear(lane,exitSweep(d,{distance:.4}))&&dockExitClear(lane,exitSweep(pivot,{turn:Math.PI}));
  const reachable=(from:typeof start,to:typeof start)=>route(lane,from,p=>Math.hypot(p.x-to.x,p.y-to.y)<=map.grid.resolution*Math.SQRT1_2);
  if(!reachable(start,target.arrival)||!reachable(target.arrival,dock.recording!.start))
    throw Error('Hin- oder Rückweg auf der Karte blockiert.');
  if(!clear)throw Error('Hin- und Rückweg planbar, Ausfahrt oder Wendefläche auf der Karte blockiert.');
}

export async function waitTripJob(robot:Robot,job:Robot['job'],signal:AbortSignal){
  if(!job||job!==robot.job)throw Error('Fahrauftrag nicht übernommen.');
  try{
    while(job.status==='running'||job.status==='paused'){
      if(robot.job!==job)throw Error('Fahrauftrag gewechselt.');
      await delay(100,undefined,{signal});
    }
    signal.throwIfAborted();
    if(job.status!=='completed'||robot.job!==job)throw Error(job.detail??'Fahrt unterbrochen.');
  }finally{
    if(signal.aborted&&robot.job===job&&robot.navigating)robot.stop('Suchfahrt beendet');
  }
}

export type SearchSteps={
  drive:()=>Promise<void>;call:()=>Promise<void>;look:()=>Promise<boolean|undefined>;
  turn:(direction:'look-left'|'look-right')=>Promise<void>;
  greet:()=>Promise<void>;home:()=>Promise<void>;report:(text:string)=>void;
};
export async function searchVisit(steps:SearchSteps,signal:AbortSignal){
  signal.throwIfAborted();
  await steps.drive();
  signal.throwIfAborted();
  steps.report('Ich schaue mich um');
  await steps.call();
  let found:boolean|undefined=false;
  for(const direction of [null,'look-left','look-right','look-right'] as const){
    signal.throwIfAborted();
    if(direction)await steps.turn(direction);
    signal.throwIfAborted();
    found=await steps.look();
    if(found!==false)break;
  }
  signal.throwIfAborted();
  if(found){
    steps.report('Jemanden gefunden');
    await steps.greet();
  }else steps.report(found===undefined?'Kamera nicht verfügbar':'Niemanden entdeckt');
  signal.throwIfAborted();
  steps.report('Zurück zur Ladestation');
  await steps.home();
  return found;
}
