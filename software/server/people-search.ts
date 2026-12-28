import {setTimeout as delay} from 'node:timers/promises';
import {clearance,inChassis,lidarBehindAxle} from './chassis.ts';
import {scanObstruction} from './navigation.ts';
import {inExitFootprint,dockExitClear,dockLaneMap,dockRetryLane,exitPose,exitSweep} from './dock-exit.ts';
import {route,segmentFree} from './planning.ts';
import type {ScanSample} from './hardware.ts';
import type {DockStation,Revision} from './schema.ts';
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

export type LaneReference=Pick<ScanSample,'yaw'|'ranges'> & {revision:string;name:string};
export type ExitGuard={reference:LaneReference;back:number;lateral:number;yaw:number};

// Compare in the original dock frame. Only side returns already present in
// the taught scan and outside the actual swept chassis qualify as wall.
function knownSide(x:number,y:number,guard:ExitGuard,remaining:number){
  const {reference,back,lateral,yaw}=guard;
  if(reference.yaw===null)return false;
  const c=Math.cos(yaw),s=Math.sin(yaw);
  const u=(x-lidarBehindAxle)*c-y*s+lidarBehindAxle-back;
  const v=(x-lidarBehindAxle)*s+y*c+lateral;
  if(Math.abs(v)<.145||Math.abs(v)>.25||u<-.61||u>.12)return false;
  const index=Math.round((Math.atan2(v,u)-reference.yaw)*180/Math.PI)+180;
  // The end of the wall can move across neighbouring laser bins.
  // Match in metres so a distant surface on the same ray cannot qualify.
  // Allow for two angular bins at the wall edge, bounded by the
  // maximum lateral deviation of the dedicated reverse routine.
  const tolerance=Math.min(.035,.022+Math.hypot(u,v)*Math.sin(2*Math.PI/180));
  let matches=false;
  for(let i=index-4;i<=index+4;i++){
    const range=reference.ranges[(i+720)%360];
    if(!range)continue;
    const angle=(i-180)*Math.PI/180+reference.yaw;
    if(Math.hypot(range*Math.cos(angle)-u,range*Math.sin(angle)-v)<tolerance){
      matches=true;
      break;
    }
  }
  if(!matches)return false;
  if(remaining>0){
    // A live return inside the swept body always vetoes motion.
    return Math.abs(y)>=.145&&!inChassis(x+Math.min(remaining,Math.max(0,-x)),y,clearance);
  }
  for(let a=0;a<=Math.max(0,Math.PI-yaw)+.07;a+=.035){
    const dx=x-lidarBehindAxle;
    if(inChassis(dx*Math.cos(a)+y*Math.sin(a)+lidarBehindAxle,-dx*Math.sin(a)+y*Math.cos(a),.008))return false;
  }
  return true;
}

export function exitFault(scan:ScanSample|null,remaining:number,now=Date.now(),guard?:ExitGuard){
  if(!scan||scan.observedAt>now||now-scan.observedAt>300)return 'Kein aktueller LiDAR-Scan für die Ausfahrt.';
  const blocked=(x:number,y:number)=>!guard||!knownSide(x,y,guard,remaining);
  if(remaining<=0)return scanObstruction(scan,Math.PI,undefined,1,(x,y)=>Math.hypot(x-lidarBehindAxle,y)<.22&&blocked(x,y));
  return scanObstruction(scan,null,undefined,-1,(x,y)=>x<0&&x>-(remaining+.17)&&
    (x<-.10?Math.abs(y)<.165:inChassis(0,y,clearance))&&blocked(x,y));
}

// Only the reverse part of the dedicated departure retraces the recorded
// approach. Never change the planner map, the pivot, unknown cells or keep-outs.
function recordedLane(map:Revision,dock:DockStation){
  const {width,height,resolution:r,origin}=map.grid,cells=map.grid.cells.slice();
  const radius=Math.ceil(.18/r)+1;
  for(const {pose} of dock.recording!.trace){
    const col=Math.floor((pose.x-origin.x)/r),row=Math.floor((pose.y-origin.y)/r);
    for(let i=Math.max(0,col-radius);i<=Math.min(width-1,col+radius);i++)
      for(let j=Math.max(0,row-radius);j<=Math.min(height-1,row+radius);j++){
        const id=j*width+i;
        const x=origin.x+(i+.5)*r,y=origin.y+(j+.5)*r;
        const side=-(x-dock.approach.x)*Math.sin(dock.approach.heading)+(y-dock.approach.y)*Math.cos(dock.approach.heading);
        if(cells[id]===100&&Math.abs(side)>.105&&inExitFootprint(pose,x,y,r/2))cells[id]=0;
      }
  }
  return {...map,grid:{...map.grid,cells}};
}

export function checkTripMap(map:Revision,room:string,scan:ScanSample,guard?:ExitGuard){
  const {dock,targets}=searchMap(map);
  const target=map.annotations.find(a=>a.kind==='room'&&a.name===room);
  if(!targets.some(t=>t.name===room)||target?.kind!=='room')throw Error('Raumziel nicht eindeutig.');
  const d=dock.approach, lane=dockRetryLane(dockLaneMap(map,d,scan),d);
  const pivot=exitPose(d,{distance:.4}),start=exitPose(pivot,{turn:Math.PI});
  const reverse=guard?.reference.revision===map.id&&guard.reference.name===dock.name?recordedLane(lane,dock):lane;
  const clear=dockExitClear(reverse,exitSweep(d,{distance:.4}))&&dockExitClear(lane,exitSweep(pivot,{turn:Math.PI}));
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
