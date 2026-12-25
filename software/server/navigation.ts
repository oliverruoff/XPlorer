import {setTimeout as sleep} from 'node:timers/promises';
import type {Help} from './recovery.ts';
import type {ScanSample,WheelSample} from './hardware.ts';
import {defaultCompanion,type Grid,type Pose,type Revision} from './schema.ts';
import {localSpace} from './steering.ts';
import {dockEntrySweep,dockExitClear,exitPose,exitSweep,inExitFootprint,protectedPoint,withStoppingRoom,wrapDockAngle} from './dock-exit.ts';
import {corridor,replanCorridor} from './corridor.ts';
import {carpetPlan} from './carpet.ts';
import {dockSegmentFree,inside,route,segmentFree,navigationGrid} from './planning.ts';
import {driveSpeeds,pivotWheelDuty} from '../drive-speed.ts';
import {RollingFix} from './rolling-fix.ts';
import {scanMatcher} from './scan-map.ts';
import {clearance,inChassis,lidarBehindAxle,navigationRadius} from './chassis.ts';
import {liveMap,type Observe,type MovingBuffer} from './live-map.ts';
import {driveDockLeg} from './dock-drive.ts';
import type {DockLeg} from './dock-reference.ts';

const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const distance=(a:Pick<Pose,'x'|'y'>,b:Pick<Pose,'x'|'y'>)=>Math.hypot(a.x-b.x,a.y-b.y);

// On XPlorer's side-mounted LD19, short reflections remain immediately after
// the four CAD-masked tray supports. These bins contribute no clearance evidence.
const supportEchoBins=[[29,33],[161,164],[230,233],[318,322]];

export function pursuit(error:number,remaining:number):[number,number] {
  const halfTrack=.187/2;
  const curvature=2*Math.sin(Math.abs(error))/Math.min(.55,remaining);
  const ratio=Math.min(.25,halfTrack*curvature);
  const outer=driveSpeeds.fast.maxDuty;
  // The ROS bridge accepts only 108/126/144/162 opposite the outer 180.
  // Quantize before checking the swept arc, not when sending the command.
  const step=18;
  const inner=Math.max(126,outer-step*Math.max(1,Math.round(outer*2*ratio/(1+ratio)/step)));
  return error>0?[inner,outer]:[outer,inner];
}

// Follow the polyline through a bend instead of aiming at its vertex.
// Check the shortcut and the swept LiDAR centre of the quantized wheel arc.
export function cornerAim(map:Revision,pose:Pose,corner:Pose,next:Pose,scan:ScanSample){
  const remaining=distance(pose,corner),out=distance(corner,next);
  const lookahead=.55;
  if(remaining>=lookahead||out<.35)return;
  const fraction=Math.min(.85,(lookahead-remaining)/out);
  const aim={x:corner.x+fraction*(next.x-corner.x),y:corner.y+fraction*(next.y-corner.y)};
  const c=Math.cos(pose.heading),s=Math.sin(pose.heading);
  const axle={x:pose.x+lidarBehindAxle*c,y:pose.y+lidarBehindAxle*s};
  const length=distance(axle,aim);
  const error=wrap(Math.atan2(aim.y-axle.y,aim.x-axle.x)-pose.heading);
  if(length<.35||Math.abs(error)>.53)return;
  const {segment}=navigationGrid(map,.035);
  if(!segment(pose,aim)||!segment(aim,next))return;
  return checkedArc(pose,scan,error,length,segment);
}

function checkedArc(pose:Pose,scan:ScanSample,error:number,length:number,segment:ReturnType<typeof navigationGrid>['segment']){
  const c=Math.cos(pose.heading),s=Math.sin(pose.heading);
  const axle={x:pose.x+lidarBehindAxle*c,y:pose.y+lidarBehindAxle*s};
  const [left,right]=Math.abs(error)<.045?[180,180]:pursuit(error,length);
  const curvature=2*(right-left)/(.18*(left+right));
  const sweep=[{x:0,y:0}];
  let prev={x:pose.x,y:pose.y};
  for(let i=1;i<=12;i++){
    const d=.45*i/12,a=pose.heading+d*curvature;
    const point={
      x:axle.x+(curvature?(Math.sin(a)-s)/curvature:d*c)-lidarBehindAxle*Math.cos(a),
      y:axle.y+(curvature?(c-Math.cos(a))/curvature:d*s)-lidarBehindAxle*Math.sin(a)
    };
    if(!segment(prev,point))return;
    sweep.push({x:point.x-pose.x,y:point.y-pose.y});
    prev=point;
  }
  if(scan.yaw===null)return;
  for(const [bin,r] of scan.ranges.entries()){
    if(r===null||r>.75)continue;
    const angle=(bin-180)*Math.PI/180+scan.yaw+pose.heading;
    const x=r*Math.cos(angle),y=r*Math.sin(angle);
    if(sweep.some(p=>(p.x-x)**2+(p.y-y)**2<=(navigationRadius+.04)**2))return;
  }
  return {error,left,right};
}

export function scanObstruction(scan:ScanSample,turn:number|null,forwardDuty:number=driveSpeeds.slow.maxDuty,direction:1|-1=1,
  gestureSweep?:(x:number,y:number)=>boolean) {
  if(scan.yaw===null) return 'LiDAR-Ausrichtung fehlt';
  const uncertainty=.02;
  const margin=clearance+uncertainty;
  const forwardReach=.1125+margin+.12+.084*(forwardDuty-driveSpeeds.slow.maxDuty)/
    (driveSpeeds.fast.maxDuty-driveSpeeds.slow.maxDuty);
  const sweep=turn===null?[]:[.33,.67,1].map(fraction=>{
    const angle=Math.max(-.35,Math.min(.35,turn))*fraction;
    return {cos:Math.cos(angle),sin:Math.sin(angle)};
  });
  const sectors=new Set<number>();
  for(const [index,range] of scan.ranges.entries()) {
    if(range===null) continue;
    const angle=wrap((index-180)*Math.PI/180+scan.yaw);
    const x=range*Math.cos(angle),y=range*Math.sin(angle);
    if(Math.abs(scan.yaw+1.53589)<.01&&(
      range<=.20&&supportEchoBins.some(([first,last])=>index>=first&&index<=last)||
      range<=.11&&inChassis(x,y,-.01))) continue;
    const swept=gestureSweep?gestureSweep(x,y):turn===null
      ?x*direction>=0&&x*direction<=forwardReach&&Math.abs(y)<navigationRadius-1e-9
      :inChassis(x,y,margin)||sweep.some(({cos,sin})=>{
        const u=(x-lidarBehindAxle)*cos+y*sin+lidarBehindAxle,v=-(x-lidarBehindAxle)*sin+y*cos;
        return inChassis(u,v,margin)||Math.hypot(u,v)<=navigationRadius+.005;
      });
    if(swept) return `LiDAR: Hindernis im Fahrbereich (${Math.round(range*100)} cm vom Sensor, ${Math.round(Math.abs(angle)*180/Math.PI)}° ${angle>=0?'links':'rechts'} von vorn)`;
    sectors.add(Math.floor((angle+Math.PI)/(Math.PI/6)));
  }
  const covered=turn===null?(direction===1?[4,5,6,7]:[10,11,0,1]).every(sector=>sectors.has(sector)):sectors.size>=10;
  return covered?null:lidarCoverageMissing;
}

const lidarCoverageMissing='LiDAR: Fahrbereich nicht ausreichend sichtbar';

export class DockVisibilityStop extends Error {
  readonly displacement:number;
  constructor(displacement:number){
    super(lidarCoverageMissing);
    this.displacement=displacement;
  }
}

export function quickBypass(map:Revision,start:Pose,target:Pose,clock:Pick<Performance,'now'>=performance){
  const len=distance(start,target);
  if(len<.9||len>5)return;
  const until=clock.now()+6;
  const {segment}=navigationGrid(map,.08);
  if(!segment(start,{x:start.x+.55*Math.cos(start.heading),y:start.y+.55*Math.sin(start.heading)}))return;
  const dx=target.x-start.x,dy=target.y-start.y;
  for(const offset of [.42,.65,.9])for(const fraction of [.5,.3,.7])for(const sign of [-1,1]){
    if(clock.now()>until)return;
    const side=sign*offset/len;
    const via={x:start.x+fraction*dx-side*dy,y:start.y+fraction*dy+side*dx,heading:0};
    if(segment(start,via)&&segment(via,target)&&clock.now()<=until)return via;
  }
}

const reverseDistance=.15;
const pivotRecoveryDistance=.12;
const navigationPivotDuty=156;

function reverseIsMapped(map:Revision,pose:Pose) {
  const distance=reverseDistance+.04;
  const steps=Math.ceil(distance/(map.grid.resolution/2));
  const {free,cell}=navigationGrid(map);
  for(let i=1;i<=steps;i++) {
    const offset=distance*i/steps;
    const next={...pose,x:pose.x-offset*Math.cos(pose.heading),y:pose.y-offset*Math.sin(pose.heading)};
    if(!free(cell(next))) return false;
  }
  return true;
}

function canRescanByTurning(map:Revision,scan:ScanSample,pose:Pose,turn:number) {
  if(scanObstruction(scan,turn+.07*Math.sign(turn))) return false;
  const {free,cell}=navigationGrid(map);
  for(const fraction of [.33,.67,1]) {
    const heading=pose.heading+(turn+.07*Math.sign(turn))*fraction;
    const sweptPose={
      x:pose.x+lidarBehindAxle*(Math.cos(pose.heading)-Math.cos(heading)),
      y:pose.y+lidarBehindAxle*(Math.sin(pose.heading)-Math.sin(heading)),heading
    };
    if(!free(cell(sweptPose))) return false;
  }
  return true;
}

class NoTravelProgress extends Error {}
class RecoveryBlocked extends Error {}
class EscapeClearanceLost extends Error {}
class EscapeTrackDeviation extends Error {
  readonly displacement:number;
  constructor(displacement:number){
    super('LiDAR-Ausweichfahrt gestoppt: Roboter hat die geprüfte Spur verlassen.');
    this.displacement=displacement;
  }
}
const recoverableNavigationError=(error:unknown):error is Error=>error instanceof Error&&(
  error instanceof NoTravelProgress||error instanceof RecoveryBlocked||
  /^(Bewegungsbereich zu eng: Abstand zum Hindernis|Kein erreichbarer Weg zum Ziel|Live-Karte: kein sicherer Weg|LiDAR: Hindernis|Auch nach Rücksetzen|Kein Fortschritt bei maximaler Leistung|Räder melden beim Drehen)/.test(error.message));

type NavigationIO={
  straightOnly?:boolean;
  dockStraight?:boolean;
  dockFootprint?:boolean;
  dockLocalTurn?:boolean;
  preciseArrival?:boolean;
  contactSeen?:()=>boolean;
  corner?:DockLeg;
  dockExit?:boolean;
  suppressDockFixes?:boolean;
  clock?:{now:()=>number;advance:(ms:number)=>Promise<void>};
  help?:Help;
  lidarEscape?:boolean;
  noProgressSeconds?:number;
  avoid?:(map:Revision,start:Pose,path:Pose[])=>Pose[];
  floorPhoto?:(at:Pose,stop:AbortSignal)=>Promise<{observe:(start:Pose,encoder:Pose,fix:Pose)=>Promise<void>}|null>;
  failure?:{goal:Pose;error:Error};
  read:()=>Promise<{wheels:WheelSample;scan:ScanSample;pose?:Pose;jumps?:number;fused?:boolean}>;
  drive:(left:number,right:number)=>void;
  pose:(pose:Pose)=>void;
  observe?:Observe;
  motionNear?:(pose:Pose)=>boolean;
  movingBuffer?:MovingBuffer;
  route?:(points:Pose[])=>void;
  waitForResume?:()=>Promise<number>;
};
export async function driveRoute(map:Revision,start:Pose,path:Pose[],signal:AbortSignal,io:NavigationIO,alignAtGoal=true,localizationGrid:Grid=map.grid) {
  if(io.dockExit)return leaveDock(map,start,path,signal,io);
  if(io.corner)return driveDockLeg(map,start,io.corner,signal,io);
  let pose=start,originalSegment:string|undefined;
  const goal=io.failure?.goal??path.at(-1);
  const track={...io,read:async()=>{
    const sample=await io.read();
    originalSegment??=sample.wheels.pose?.segment;
    if(sample.wheels.pose?.segment!==originalSegment)throw new Error('Wheel odometry reset');
    return sample;
  },pose:(p:Pose)=>{pose=p;io.pose(p);}};
  let displaced=0;
  const alignAtStart=io.preciseArrival&&goal&&distance(start,goal)<=.26;
  try {
    if(alignAtStart){
      const aligned=await alignDockRecording(map,goal,track,signal);
      if(aligned!==null)return aligned;
    }
    if(io.failure){io.drive(0,0);throw io.failure.error;}
    return await runRoute(map,start,path,signal,track,alignAtGoal,localizationGrid);
  }
  catch(error){
    // runRoute's finally has already stopped both wheels. Never auto-retry sensor faults.
    if(io.straightOnly||!goal||signal.aborted||!(error instanceof Error))throw error;
    if(io.preciseArrival&&!alignAtStart&&distance(pose,goal)<=.26&&recoverableNavigationError(error)){
      const aligned=await alignDockRecording(map,goal,track,signal);
      if(aligned!==null)return aligned;
    }
    if(io.lidarEscape&&recoverableNavigationError(error)){
      const live=liveMap(map,io.observe,io.movingBuffer);
      const visited:Pose[]=[];
      let failure=error;
      for(let attempt=0;attempt<3;attempt++){
        const stopped=await stationaryEscapeSample(track,signal);
        pose=stopped.pose;
        visited.push(pose);
        const escape=chooseLidarEscape(map,pose,stopped.scan,visited);
        if(!escape)throw new Error(`${failure.message} · Kein ausreichend sichtbarer, freier LiDAR-Ausweg.`);
        const turned=exitPose(pose,{turn:escape.turn});
        io.route?.([pose,turned,exitPose(turned,{distance:-escape.travel})]);
        try{
          if(escape.turn)await driveEscapeStep(map,track,signal,stopped,{turn:escape.turn});
          const aligned=await stationaryEscapeSample(track,signal);
          // A short pivot can already open a route. Never execute the
          // previously planned translation from a different heading.
          if(aligned.jumps!==stopped.jumps)throw Error('LiDAR-Ausweichfahrt: Position korrigiert.');
          if(distance(aligned.pose,turned)>.035||Math.abs(wrap(aligned.pose.heading-turned.heading))>.085)
            throw new EscapeTrackDeviation(0);
          displaced+=await driveEscapeStep(map,track,signal,aligned,{distance:-escape.travel});
        }catch(error){
          if(!(error instanceof EscapeTrackDeviation))throw error;
          displaced+=error.displacement;
          failure=error;
        }
        const settled=await stationaryEscapeSample(track,signal);
        if(settled.jumps!==stopped.jumps)throw Error('LiDAR-Ausweichfahrt: Position korrigiert.');
        track.pose(settled.pose);
        live.update(settled.scan,pose);
        const next=await replanCorridor(live.map,pose,goal,.22,signal);
        if(!next)continue;
        io.route?.([pose,...next]);
        try{
          return displaced+await runRoute(map,pose,next,signal,track,alignAtGoal,localizationGrid,live);
        }catch(error){
          if(signal.aborted||!recoverableNavigationError(error))throw error;
          failure=error;
        }
      }
      throw new Error(`LiDAR-Ausweichfahrt nach drei Versuchen beendet: ${failure.message}`);
    }
    if(!io.help)throw error;
    const budget=AbortSignal.timeout(io.preciseArrival?600_000:180_000);
    const recoverySignal=AbortSignal.any([signal,budget]);
    const decision=await io.help({error:error.message,pose,goal,revision:map.id},recoverySignal);
    recoverySignal.throwIfAborted();
    if(decision==='stop'||!recoverableNavigationError(error))throw error;
    let escapeDistance=0;
    const attemptRecovery=async(attempt:number,signal:AbortSignal)=>{
    await io.waitForResume?.();
    const match=scanMatcher(localizationGrid,true),live=liveMap(map,io.observe,io.movingBuffer);
    const stopped=pose;
    let last=-1,lastWheel=-1;
    const observations:ScanSample[]=[];
    let parked:WheelSample['pose'];
    for(let i=0;i<2;i++){
      if(io.clock)await io.clock.advance(200);else await sleep(200,undefined,{signal});
       const {scan,wheels,pose:estimate}=await track.read();
       const fix=estimate??match(scan,stopped)?.pose;
      if(scan.yaw===null||!fix||!wheels.pose?.calibrated||scan.observedAt<=last||wheels.observedAt<=lastWheel||
        parked&&(distance(parked,wheels.pose)>.004||Math.abs(wrap(parked.yaw-wheels.pose.yaw))>.025)||
        distance(fix,stopped)>.08||Math.abs(wrap(fix.heading-stopped.heading))>.12||
        i>0&&(distance(fix,pose)>.035||Math.abs(wrap(fix.heading-pose.heading))>.06))throw new Error('Bergung: Position nicht bestätigt');
      // Fuse two independent stationary fixes instead of jumping to either
      // side of a grid-cell boundary on the basis of the last beam set.
      pose=i===0?fix:{x:(fix.x+pose.x)/2,y:(fix.y+pose.y)/2,heading:wrap(pose.heading+wrap(fix.heading-pose.heading)/2)};
      last=scan.observedAt;lastWheel=wheels.observedAt;parked=wheels.pose;observations.push(scan);
    }
    signal.throwIfAborted();
    for(const scan of observations)live.update(scan,pose);
    if(io.preciseArrival&&distance(pose,goal)<=.26){
      const aligned=await alignDockRecording(live.map,goal,track,signal);
      if(aligned!==null)return escapeDistance+aligned;
    }
    const plan=(from:Pose,to:Pose)=>replanCorridor(live.map,from,to,.32,signal);
    const leg=async(from:Pose,to:Pose,description:string)=>{
      const checked=await plan(from,to);
      if(!checked)throw new RecoveryBlocked(`Bergung: kein freier Weg ${description}`);
      return checked;
    };
    const side=(decision==='right'?-1:1)*(attempt%2===0?1:-1);
    const via={...pose,x:pose.x-side*.32*Math.sin(pose.heading),y:pose.y+side*.32*Math.cos(pose.heading)};
    let escape=decision==='retry'
      ?attempt>0&&segmentFree(live.map,pose,via,.03)?[via]:undefined
      :await plan(pose,via);
    if(!escape&&io.preciseArrival&&attempt>0){
      const scan=observations.at(-1)!;
      const back={distance:reverseDistance};
      const rearSweep=exitSweep(pose,withStoppingRoom(back));
      const c=Math.cos(pose.heading),s=Math.sin(pose.heading);
      if(attempt%2&&dockExitClear(live.map,rearSweep)&&!scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1,
        (x,y)=>rearSweep.some(p=>inExitFootprint(p,pose.x+x*c-y*s,pose.y+x*s+y*c)))){
        const target=exitPose(pose,back);
        io.route?.([pose,target]);
        escapeDistance+=await leaveDock(live.map,pose,[target],signal,track,reverseDistance);
        signal.throwIfAborted();
        // Check the route on the next pass with new stationary observations.
        throw new RecoveryBlocked('Bergung: nach kurzem Rücksetzen neu planen');
      }
      const ahead={...pose,x:pose.x+.15*c,y:pose.y+.15*s};
      if(segmentFree(live.map,pose,ahead,.03)&&!scanObstruction(scan,null))escape=[ahead];
    }
    if(escape?.length){
      io.route?.([pose,...escape]);
      escapeDistance+=await runRoute(map,pose,escape,signal,track,false,localizationGrid,live);
      signal.throwIfAborted();
    }
    // At a precise arrival the destination may be clear for driving straight
    // through, yet a pivot there sweeps the chassis into a nearby obstacle.
    // Move the alignment out into open space before trying the same goal again.
    if(io.preciseArrival&&alignAtGoal&&distance(pose,goal)<.65){
      for(const offset of [[.35,.55,.75],[.55,.75,.35],[.75,.35,.55]][attempt%3]){
        const staging={...goal,x:goal.x-offset*Math.cos(goal.heading),y:goal.y-offset*Math.sin(goal.heading)};
        if(!segmentFree(live.map,staging,staging,.10)||!segmentFree(live.map,staging,goal))continue;
        const approach=await plan(pose,staging);
        if(!approach)continue;
        io.route?.([pose,...approach,goal]);
        escapeDistance+=await runRoute(map,pose,approach,signal,track,true,localizationGrid,live);
        signal.throwIfAborted();
        if(!segmentFree(live.map,pose,goal))throw new RecoveryBlocked('Bergung: Gerade Anfahrt nach dem Ausrichten blockiert');
        io.route?.([pose,goal]);
        return escapeDistance+await runRoute(map,pose,[goal],signal,track,true,localizationGrid,live);
      }
    }
    const next=await leg(pose,goal,'zum ursprünglichen Ziel');
    io.route?.([pose,...next]);
    return escapeDistance+await runRoute(map,pose,next,signal,track,alignAtGoal,localizationGrid,live);
    };
    const limit=io.preciseArrival?20:6;
    const now=io.clock?.now??(()=>performance.now());
    const deadline=now()+(io.preciseArrival?600_000:180_000);
    for(let attempt=0;attempt<limit;attempt++){
      try{
        return await attemptRecovery(attempt,recoverySignal);
      }catch(failure){
        if(signal.aborted)signal.throwIfAborted();
        if(budget.aborted||now()>=deadline)throw Error('Bergung: Zeitlimit erreicht.');
        if(!recoverableNavigationError(failure))throw failure;
        if(attempt===limit-1)throw Error(`Bergung nach ${limit} Versuchen beendet: ${failure.message}`);
        if(io.clock)await io.clock.advance(1000);
        else await sleep(1000,undefined,{signal:recoverySignal});
      }
    }
    throw error;
  }
}

type EscapeStep={turn:number}|{distance:number};

async function alignDockRecording(map:Revision,goal:Pose,io:NavigationIO,signal:AbortSignal,replans=2):Promise<number|null>{
  let sample=await stationaryEscapeSample(io,signal);
  const {pose,scan}=sample;
  const angle=wrap(goal.heading-pose.heading);
  if(distance(pose,goal)<=.025&&Math.abs(angle)<=.10)return 0;
  if(distance(pose,goal)>.26)return null;
  const dx=goal.x-pose.x+lidarBehindAxle*(Math.cos(goal.heading)-Math.cos(pose.heading));
  const dy=goal.y-pose.y+lidarBehindAxle*(Math.sin(goal.heading)-Math.sin(pose.heading));
  const length=Math.hypot(dx,dy);
  const bearing=wrap(Math.atan2(dy,dx)-pose.heading);
  const candidates:EscapeStep[][]=length<.012?[[{turn:angle}]]:[1,-1].flatMap(direction=>{
    const turn=wrap(bearing+(direction<0?Math.PI:0));
    const finish=wrap(angle-turn);
    return [turn,turn-Math.sign(turn)*2*Math.PI].map(first=>[
      {turn:first},{distance:-direction*length},{turn:finish}
    ]);
  });
  // A centimetre of lateral scan noise can turn a short correction into
  // two quarter-turns. Prefer the recorded axis if it ends in tolerance.
  const along=dx*Math.cos(goal.heading)+dy*Math.sin(goal.heading);
  const cross=dy*Math.cos(goal.heading)-dx*Math.sin(goal.heading);
  if(length<.12&&Math.abs(cross)<.014){
    candidates.unshift([{turn:angle},{distance:-along}]);
  }
  if(length<=.022)candidates.unshift([{turn:angle}]);
  const plans=candidates.map(steps=>{
    let start=pose;
    const legs=steps.filter(step=>Math.abs('turn' in step?step.turn:step.distance)>.015).map(motion=>{
      const leg={start,motion};
      start=exitPose(start,motion);
      return leg;
    });
    const rotation=legs.reduce((total,{motion})=>total+('turn' in motion?Math.abs(motion.turn):0),0);
    return {legs,rotation};
  }).sort((a,b)=>a.rotation-b.rotation);
  const plan=plans.find(({legs})=>legs.length&&legs.every(({start,motion})=>escapeClear(map,start,scan,motion,pose)));
  if(!plan)return null;
  io.route?.([pose,...plan.legs.map(({start,motion})=>exitPose(start,motion))]);
  let travelled=0;
  for(const {motion} of plan.legs){
    try{
      travelled+=await driveEscapeStep(map,io,signal,sample,motion);
    }catch(error){
      if(!(error instanceof EscapeClearanceLost)||!replans)throw error;
      // The step has stopped. Discard its remaining motions, require fresh
      // stationary scans and check the complete new sweep before moving.
      if(io.clock)await io.clock.advance(800);else await sleep(800,undefined,{signal});
      const next=await alignDockRecording(map,goal,io,signal,replans-1);
      if(next===null)throw error;
      return travelled+next;
    }
    sample=await stationaryEscapeSample(io,signal);
    io.pose(sample.pose);
    if(distance(sample.pose,goal)<=.025&&Math.abs(wrap(sample.pose.heading-goal.heading))<=.10)break;
  }
  // The dock controller checks the settled pose again and can request
  // another alignment. A completed manoeuvre is not a sensor fault.
  return travelled;
}

function escapeClear(map:Revision,start:Pose,scan:ScanSample,step:EscapeStep,scanPose=start) {
  const turning='turn' in step;
  const direction=turning||step.distance<0?1:-1;
  const sweep=turning?exitSweep(start,withStoppingRoom(step)):
    dockEntrySweep(start,exitPose(start,{distance:step.distance-direction*.06}));
  if(sweep.some(p=>protectedPoint(map,p)))return false;
  const c=Math.cos(scanPose.heading),s=Math.sin(scanPose.heading);
  return !scanObstruction(scan,turning?step.turn:null,undefined,direction,(x,y)=>
    sweep.some(p=>inExitFootprint(p,scanPose.x+x*c-y*s,scanPose.y+x*s+y*c,.012)));
}

export function chooseLidarEscape(map:Revision,start:Pose,scan:ScanSample,visited:Pose[]=[]){
  if(scan.yaw===null)return;
  const yaw=scan.yaw;
  const candidates=Array.from({length:36},(_,index)=>{
    const angle=wrap(index*Math.PI/18);
    const bin=Math.round((angle-yaw)*180/Math.PI)+180;
    // Require returns across the opening, not one long ray between obstacles.
    const opening=Math.min(...[-24,-16,-8,0,8,16,24].map(offset=>Math.max(
      ...[-2,-1,0,1,2].map(delta=>scan.ranges[(bin+offset+delta+720)%360]??0))));
    const reverse=index===18;
    return {opening,turn:reverse?0:angle,travel:(reverse?-1:1)*Math.min(.5,opening*.25)};
  }).sort((a,b)=>b.opening-a.opening||Math.abs(a.turn)-Math.abs(b.turn));
  for(const candidate of candidates){
    if(Math.abs(candidate.travel)<.12)break;
    const {turn,travel}=candidate;
    const aligned=exitPose(start,{turn});
    const target=exitPose(aligned,{distance:-travel});
    if(visited.some(previous=>distance(previous,target)<.11))continue;
    if(turn&&!escapeClear(map,start,scan,{turn}))continue;
    // Transform points from the same stationary scan into the proposed lane.
    // Coverage is checked again from the actual aligned position before driving.
    const sweep=dockEntrySweep(aligned,exitPose(aligned,{distance:-travel-Math.sign(travel)*.06}));
    if(sweep.some(p=>protectedPoint(map,p)))continue;
    const c=Math.cos(start.heading),s=Math.sin(start.heading);
    if(scanObstruction(scan,turn||null,undefined,travel>0?1:-1,(x,y)=>
      sweep.some(p=>inExitFootprint(p,start.x+x*c-y*s,start.y+x*s+y*c,.012))))continue;
    return candidate;
  }
}

async function escapeSample(io:NavigationIO,signal:AbortSignal){
  signal.throwIfAborted();
  const sample=await io.read();
  signal.throwIfAborted();
  if(!sample.pose||!sample.wheels.pose?.calibrated||!sample.wheels.velocityMode)
    throw Error('LiDAR-Ausweichfahrt gestoppt: Position oder Radodometrie nicht verfügbar.');
  return {...sample,pose:sample.pose,wheel:sample.wheels.pose};
}

async function stationaryEscapeSample(io:NavigationIO,signal:AbortSignal){
  io.drive(0,0);
  let parked:Awaited<ReturnType<typeof escapeSample>>|undefined;
  for(let attempt=0;attempt<30;attempt++){
    const sample=await escapeSample(io,signal);
    if(sample.wheels.motorDuty?.every(duty=>duty===0)){
      if(!parked||sample.jumps!==parked.jumps||distance(sample.pose,parked.pose)>.025||
        Math.abs(wrap(sample.pose.heading-parked.pose.heading))>.045||distance(sample.wheel,parked.wheel)>.004||
        Math.abs(wrap(sample.wheel.yaw-parked.wheel.yaw))>.025)parked=sample;
      else if(sample.scan.observedAt>parked.scan.observedAt&&sample.wheels.observedAt>parked.wheels.observedAt)return sample;
    }else parked=undefined;
    if(io.clock)await io.clock.advance(50);else await sleep(50,undefined,{signal});
  }
  throw Error('LiDAR-Ausweichfahrt gestoppt: Stillstand nicht bestätigt.');
}

async function driveEscapeStep(map:Revision,io:NavigationIO,signal:AbortSignal,
  start:Awaited<ReturnType<typeof escapeSample>>,step:EscapeStep){
  const turning='turn' in step,amount=turning?step.turn:step.distance;
  const sign=Math.sign(amount),length=Math.abs(amount);
  const now=io.clock?.now??(()=>performance.now());
  const deadline=now()+14_000;
  const c=Math.cos(start.pose.heading),s=Math.sin(start.pose.heading);
  const rotation=start.pose.heading-start.wheel.yaw;
  let best=0,lastProgress=now(),stoppedAt:number|undefined;
  let stopping=false;
  let yaw=0,previousYaw=start.wheel.yaw;
  try{
    while(now()<deadline){
      const sample=await escapeSample(io,signal);
       yaw+=wrap(sample.wheel.yaw-previousYaw);
       previousYaw=sample.wheel.yaw;
      const dx=sample.wheel.x-start.wheel.x,dy=sample.wheel.y-start.wheel.y;
      const x=dx*Math.cos(rotation)-dy*Math.sin(rotation),y=dx*Math.sin(rotation)+dy*Math.cos(rotation);
      const progress=turning?sign*yaw:-sign*(x*c+y*s);
      const expected=exitPose(start.pose,{turn:yaw});
      expected.x+=x;
      expected.y+=y;
      if(io.motionNear?.(sample.pose))throw Error('LiDAR-Ausweichfahrt gestoppt: Bewegung im Nahbereich.');
      if(sample.jumps!==start.jumps||progress<-.025||
        distance(sample.pose,expected)>.045||Math.abs(wrap(sample.pose.heading-expected.heading))>.10||
        progress>length+(turning?.085:.045)||
        (turning?Math.hypot(x,y)>.025:Math.abs(-x*s+y*c)>.022||Math.abs(yaw)>.055))
        throw new EscapeTrackDeviation(turning?0:Math.max(0,progress));
      const remaining=length-progress;
      if(stopping||remaining<=(turning?.055:.009)){
        stopping=true;
        io.drive(0,0);
        if(sample.wheels.motorDuty?.every(duty=>duty===0)){
          stoppedAt??=sample.wheels.observedAt;
          if(sample.wheels.observedAt>stoppedAt)return turning?0:progress;
        }
      }else{
        if(!escapeClear(map,sample.pose,sample.scan,turning?{turn:sign*remaining}:{distance:sign*remaining}))
          throw new EscapeClearanceLost('LiDAR-Ausweichfahrt gestoppt: Fahrbereich nicht mehr frei oder sichtbar.');
        if(progress>best+(turning?.015:.004)){best=progress;lastProgress=now();}
        if(now()-lastProgress>2000)throw Error('LiDAR-Ausweichfahrt gestoppt: kein Fahrfortschritt.');
        const duty=turning?(remaining<.30?42:70):(remaining<.055?45:62);
        io.drive(-sign*duty,turning?sign*duty:-sign*duty);
      }
      if(io.clock)await io.clock.advance(50);else await sleep(50,undefined,{signal});
    }
    throw Error('LiDAR-Ausweichfahrt gestoppt: Zeitlimit erreicht.');
  }finally{io.drive(0,0);}
}

async function leaveDock(map:Revision,start:Pose,path:Pose[],signal:AbortSignal,io:NavigationIO,reverseLength=.40) {
  const from=start;
  const clock=io.clock??performance;
  const wait=()=>io.clock?io.clock.advance(50):sleep(50,undefined,{signal});
  try{
    if(path.length!==1)throw Error('Ausfahrt erfordert genau eine gerade Strecke.');
    const target=path[0];
    const turnAngle=wrap(target.heading-from.heading);
    if(Math.abs(turnAngle)>2.8){
      const step={turn:turnAngle};
      const direction=Math.sign(turnAngle),goal=Math.abs(turnAngle);
      const end=exitPose(from,step);
      if(distance(end,target)>.001)throw Error('Ausfahrt: Drehziel liegt nicht auf der Radachse.');
      const sweep=exitSweep(from,withStoppingRoom(step));
      if(io.dockLocalTurn?sweep.some(p=>protectedPoint(map,p)):!dockExitClear(map,sweep))
        throw Error('Wendeplatz auf der Karte blockiert.');
      const deadline=clock.now()+14_000;
      let stillAt:number|null=null;
      let turned=0,previous=from.heading;
      while(clock.now()<deadline){
        await io.waitForResume?.();
        signal.throwIfAborted();
        const {scan,wheels,pose}=await io.read();
        signal.throwIfAborted();
        if(!pose||!wheels.velocityMode||io.motionNear?.(pose))throw Error('Wendeplatz nicht sicher verfügbar.');
        turned+=direction*wrap(pose.heading-previous);
        previous=pose.heading;
        if(distance(exitPose(from,{turn:direction*turned}),pose)>.018||turned<-.04||turned>goal+.085)
          throw Error('Roboter hat die geprüfte Wende verlassen.');
        const c=Math.cos(pose.heading),s=Math.sin(pose.heading);
        const obstacle=scanObstruction(scan,.35,undefined,1,(x,y)=>
          sweep.some(p=>inExitFootprint(p,pose.x+x*c-y*s,pose.y+x*s+y*c)));
        if(obstacle)throw Error(obstacle);
        const remaining=goal-turned;
        if(remaining<=.025){
          io.drive(0,0);
          if(wheels.motorDuty?.every(duty=>duty===0)){
            stillAt??=wheels.observedAt;
            if(wheels.observedAt>stillAt)return 0;
          }
        }else{
          stillAt=null;
          const speed=remaining<.30?42:70;
          io.drive(-direction*speed,direction*speed);
        }
        await wait();
      }
      throw Error('Zeitgrenze für die 180°-Wende erreicht.');
    }
    {
      const c=Math.cos(from.heading),s=Math.sin(from.heading);
      const distanceBack=(from.x-target.x)*c+(from.y-target.y)*s;
       if(Math.abs(distanceBack-reverseLength)>.0001||Math.abs(wrapDockAngle(target.heading-from.heading))>.0001||
         Math.abs((target.x-from.x)*s-(target.y-from.y)*c)>.0001)throw Error(`Ausfahrt muss ${Math.round(reverseLength*100)} cm gerade rückwärts verlaufen.`);
      let deadline=clock.now()+11000;
      let best=0,stalledAt=clock.now();
      let odometryStart:WheelSample['pose'];
      io.drive(0,0);
      let stillAt:number|null=null;
      for(;;){
        const paused=(await io.waitForResume?.())??0;
        deadline+=paused;stalledAt+=paused;
        signal.throwIfAborted();
         const {scan,wheels}=await io.read();
         signal.throwIfAborted();
         const wheel=wheels.pose;
         if(!wheel||clock.now()>=deadline)throw Error('Ausfahrt gestoppt: Position oder Fahrfortschritt fehlt.');
         odometryStart??=wheel;
         if(wheel.segment!==odometryStart.segment)throw Error('Radodometrie während der Ausfahrt zurückgesetzt.');
         const rotation=from.heading-odometryStart.yaw;
         const dx=wheel.x-odometryStart.x,dy=wheel.y-odometryStart.y;
         const heading=wrap(from.heading+wheel.yaw-odometryStart.yaw);
         const pose={x:from.x+dx*Math.cos(rotation)-dy*Math.sin(rotation)+lidarBehindAxle*(c-Math.cos(heading)),
           y:from.y+dx*Math.sin(rotation)+dy*Math.cos(rotation)+lidarBehindAxle*(s-Math.sin(heading)),heading};
        if(io.motionNear?.(pose))throw Error('Ausfahrt gestoppt: Bewegung nahe der Ladestation.');
        const headingError=wrapDockAngle(target.heading-pose.heading);
        const travelled=(from.x-pose.x)*c+(from.y-pose.y)*s;
        const remaining=distanceBack-travelled;
        if(travelled>best+.003){best=travelled;stalledAt=clock.now();}
         if(clock.now()-stalledAt>(best<.012?2250:850))throw Error('Ausfahrt gestoppt: Kein Fahrfortschritt.');
        if(Math.abs((pose.x-from.x)*s-(pose.y-from.y)*c)>.008||Math.abs(headingError)>.045||travelled<-.01||remaining<-.015)
          throw Error('Ausfahrt gestoppt: Roboter ist von der geprüften Spur abgewichen.');
        if(remaining<=.006){
          io.drive(0,0);
          if(wheels.motorDuty?.every(duty=>duty===0)){
            stillAt??=wheels.observedAt;
            if(wheels.observedAt>stillAt){
              return travelled;
            }
          }
          await wait();
          continue;
        }
        stillAt=null;
        const sweep=exitSweep(pose,withStoppingRoom({distance:remaining}));
        if(!dockExitClear(map,sweep))throw Error('Ausfahrt gestoppt: Der Fahrbereich auf der Karte ist blockiert.');
        const cp=Math.cos(pose.heading),sp=Math.sin(pose.heading);
        const obstacle=scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1,(x,y)=>
          sweep.some(p=>inExitFootprint(p,pose.x+x*cp-y*sp,pose.y+x*sp+y*cp)));
        if(obstacle)throw Error(obstacle);
         const speed=travelled<.025?90:remaining<.055?45:62;
        io.drive(-speed,-speed);
        io.pose(pose);
        await wait();
      }
    }
  }finally{io.drive(0,0);}
}

async function runRoute(base:Revision,start:Pose,path:Pose[],signal:AbortSignal,io:NavigationIO,alignAtGoal:boolean,localizationGrid:Grid,
  live=liveMap(base,io.observe,io.movingBuffer)):Promise<number> {
  const performance=io.clock??globalThis.performance;
  // All real routes use the full controller. Only the simulator isolates features for A/B runs.
  const hardware=!io.clock;
  const enabled=(name:string)=>hardware||typeof process!=='undefined'&&process.env['XPLORER_SIM_'+name]==='1';
  const flow=enabled('FLOW');
  const curves=enabled('CURVES');
  const localYaw=hardware&&process.env.XPLORER_ESP_LINE_HOLD==='1';
  const rollingFix=enabled('ROLLING')?new RollingFix():null;
  const ramp=enabled('RAMP');
  let rollingFixes=0;
  const fastDistance=flow?.36:.45,normalDistance=flow?.23:.30;
  const delay=(ms:number,_:undefined,opts:{signal:AbortSignal})=>io.clock?io.clock.advance(ms):sleep(ms,undefined,opts);
  const match=scanMatcher(localizationGrid);
  const map=live.map;
  const goal=path.at(-1);
  const terminal=goal&&alignAtGoal?{x:goal.x+lidarBehindAxle*Math.cos(goal.heading),y:goal.y+lidarBehindAxle*Math.sin(goal.heading)}:null;
  const {wheels,pose:initialEstimate,jumps:initialJumps}=await io.read();
  let origin=wheels.pose!,anchor=start;
  const segment=origin.segment;
  const wheelPose=(odometry:NonNullable<WheelSample['pose']>):Pose=>{
    if(odometry.segment!==segment) throw new Error('Wheel odometry reset');
    const rotation=wrap(anchor.heading-origin.yaw);
    const cosine=Math.cos(rotation),sine=Math.sin(rotation);
    const dx=odometry.x-origin.x,dy=odometry.y-origin.y;
    const heading=wrap(odometry.yaw+rotation);
    return {
      x:anchor.x+dx*cosine-dy*sine+lidarBehindAxle*(Math.cos(anchor.heading)-Math.cos(heading)),
      y:anchor.y+dx*sine+dy*cosine+lidarBehindAxle*(Math.sin(anchor.heading)-Math.sin(heading)),
      heading
    };
  };
  const rugs=map.annotations.filter(a=>a.kind==='carpet');
  const shortcuts:Revision=rugs.length?{...map,annotations:map.annotations.map(a=>a.kind==='carpet'?{...a,kind:'keep-out' as const}:a)}:map;
  let floorFrame:{at:Pose;capture:ReturnType<NonNullable<NavigationIO['floorPhoto']>>}|null=null;
  let photoStop:AbortController|null=null;
  const plan=(at:Pose,steps:Pose[])=>carpetPlan(map,at,io.avoid?.(map,at,steps)??steps);
  let targets=io.straightOnly?path:plan(start,path);
  let protectedPath=targets!==path;
  if(protectedPath)io.route?.([start,...targets]);
  let pose=start,displacement=0,lastFix=0,lastProgress=performance.now(),progressPose=start;
  let travelCheckpoint=start,lastTravel=lastProgress;
  const noProgressSeconds=io.noProgressSeconds??defaultCompanion.noProgressSeconds;
  let deadline=lastProgress+240_000;
  const positionTolerance=Math.min(io.preciseArrival?.018:.05,map.grid.resolution);
  const headingTolerance=io.preciseArrival?.075:.12;
  let blockedSince:number|null=null;
  let clearScans=0,lastRecoveryScan=0,lastTurnAt=-Infinity;
  let rescanTurn:{heading:number;until:number}|null=null;
  let motion:'turn'|'forward'|null=null;
  let assist:{duty:number;until:number;distance:number}|null=null;
  let lastRetreat:Pose|null=null;
  let reversing:{from:Pose;until:number;boostRetry:boolean}|null=null;
  let pivotRecovery:{from:Pose;ahead:Pick<Pose,'x'|'y'>;until:number;duty:number}|null=null;
  let lastPivotRecovery=-Infinity;
  let retry:{until:number;distance:number}|null=null;
  let yieldingSince:number|null=null;
  let replanSince:number|null=null;
  let replanScan:number|null=null,lastPlan=-Infinity;
  let blockedRouteScan:number|null=null,blockedRouteScans=0;
  let lastRolling=-Infinity;
  let straightStart:{pose:Pose;stamp:number}|null=null;
  let bending=false;
  let forwardDuty=0,settling=false,aligning=false;
  let local=localSpace(map,start);
  const stops:Record<string,number>={};
  let driving=false;
  let hold:{reason:string;since:number}|undefined;
  const drive=(left:number,right:number,reason='Manöver')=>{
    if(!io.dockFootprint&&!local.clear(left,right))throw new Error('Bewegungsbereich zu eng: Abstand zum Hindernis');
    if(driving&&!left&&!right){
      stops[reason]=(stops[reason]??0)+1;
      hold={reason,since:performance.now()};
    }
    if(hold&&(left||right)){
      const duration=performance.now()-hold.since;
      if(hardware&&duration>=1000)console.info(`Navigation: Pause ${Math.round(duration)} ms (${hold.reason}), Fahrt fortgesetzt`);
      hold=undefined;
    }
    driving=!!(left||right);
    if(left||right){photoStop?.abort();photoStop=null;}
    if(left!==right||left<0)floorFrame=null; // no attribution across pivots or retreats
    if(left<=0||left!==right){lastRolling=-Infinity;straightStart=null;}
    bending=left>0&&right>0&&left!==right;
    forwardDuty=left>0&&right>0?Math.max(left,right):0;
    io.drive(left,right);
  };
  const forwardRecovery=(pose:Pose,target:Pose,scan:ScanSample,now:number,boost=false)=>{
    if(displacement-lastPivotRecovery<.4||distance(pose,target)<pivotRecoveryDistance+.04) return null;
    const bearing=Math.atan2(target.y-pose.y,target.x-pose.x);
    if(Math.abs(wrap(bearing-pose.heading))>.65) return null;
    const reach=pivotRecoveryDistance+.04;
    const ahead={x:pose.x+reach*Math.cos(pose.heading),y:pose.y+reach*Math.sin(pose.heading)};
    if(distance(ahead,target)>=distance(pose,target)||!segmentFree(map,pose,ahead)||scanObstruction(scan,null)) return null;
    if(!segmentFree(map,ahead,target)&&
      !route(map,{...ahead,heading:pose.heading},p=>distance(p,target)<=map.grid.resolution*Math.SQRT1_2)) return null;
    const preferredDuty=boost?driveSpeeds.fast.maxDuty:driveSpeeds.normal.maxDuty;
    const preferredBlocked=scanObstruction(scan,null,preferredDuty);
    if(boost&&preferredBlocked) return null;
    const duty=preferredBlocked?driveSpeeds.slow.maxDuty:preferredDuty;
    lastPivotRecovery=displacement;
         motion=null;
         replanSince=null;
         blockedRouteScan=null;
         blockedRouteScans=0;
    return {from:pose,ahead,until:now+1500,duty};
  };
  try {
    for(let index=0;index<targets.length;) {
      signal.throwIfAborted();
      const paused=await io.waitForResume?.();
      if(paused) {
        deadline+=paused;
        lastProgress=performance.now();
        lastTravel=lastProgress;
        progressPose=pose;
        blockedSince=null;
        rescanTurn=null;
        motion=null;
        if(reversing) reversing.until+=paused;
        if(pivotRecovery) pivotRecovery.until+=paused;
        if(retry) retry.until+=paused;
      }
       const {scan,wheels,pose:estimate,jumps,fused}=await io.read();
       if(jumps!==initialJumps&&estimate){
         drive(0,0,'LiDAR-Positionskorrektur');
         if(io.straightOnly||!goal)throw Error('Streckenfahrt gestoppt: LiDAR hat die Startposition korrigiert.');
         const fresh={...base,grid:localizationGrid};
         const updated=liveMap(fresh,io.observe,io.movingBuffer);
         updated.update(scan,estimate);
         const nextPath=corridor(updated.map,estimate,goal);
         if(!nextPath)throw Error('Kein erreichbarer Weg zum Ziel nach LiDAR-Positionskorrektur');
         io.pose(estimate);
         io.route?.([estimate,...nextPath]);
         return displacement+await runRoute(fresh,estimate,nextPath,signal,io,alignAtGoal,localizationGrid,updated);
       }
      if(performance.now()>deadline) throw new Error('Maximum navigation time exceeded');
        const next=io.dockFootprint?wheelPose(wheels.pose!):estimate??wheelPose(wheels.pose!);
       if(!io.dockFootprint){
         live.update(scan,next);
         local=localSpace(map,next);
       }
      displacement+=distance(pose,next);
       pose=next;
       io.pose(pose);
       if(io.floorPhoto&&!driving&&!photoStop&&(wheels.motorDuty?.every(duty=>duty===0)||io.clock&&!wheels.motorDuty)&&
          (!floorFrame||distance(floorFrame.at,pose)>=.8)){
         const previous=floorFrame;
         const at=pose;
         if(previous){
           const fix=match(scan,at)?.pose;
           if(fix&&distance(at,fix)<.12)void previous.capture.then(frame=>frame?.observe(previous.at,at,fix)).catch(()=>{});
         }
         photoStop=new AbortController();
         floorFrame={at,capture:io.floorPhoto(at,photoStop.signal).catch(()=>null)};
       }
      // Additional conservative pause. Static obstacles and all raw LiDAR
      // interlocks still apply independently of the motion estimate.
      const at=performance.now();
      if(io.motionNear?.(pose)){
        drive(0,0,'Bewegung im Nahbereich');motion=null;assist=null;forwardDuty=0;
        yieldingSince??=at;
        if(at-yieldingSince>=15000)throw Error('Bewegung im Nahbereich: Fahrt gestoppt');
        await delay(50,undefined,{signal});continue;
      }
      if(yieldingSince!==null){
        yieldingSince=null;lastProgress=lastTravel=at;progressPose=travelCheckpoint=pose;
        reversing=null;pivotRecovery=null;retry=null;rescanTurn=null;blockedSince=null;
      }
      if(io.straightOnly){
        // A distance request never authorizes a turn, detour or recovery manoeuvre.
        const target=targets[0],axis=io.dockStraight?target.heading:start.heading;
        const c=Math.cos(axis),s=Math.sin(axis);
        const requested=(target.x-start.x)*c+(target.y-start.y)*s;
        const direction=requested<0?-1:1;
        const dx=pose.x-start.x,dy=pose.y-start.y;
        const travelled=direction*(dx*c+dy*s);
        const remaining=Math.abs(requested)-travelled;
        if(!Number.isFinite(remaining)||travelled<-.02||Math.abs(dx*s-dy*c)>.05||Math.abs(wrap(pose.heading-start.heading))>.15)
          throw Error('Geradeausfahrt gestoppt: Abweichung von der Fahrtrichtung.');
        if(remaining<-.05)throw Error('Streckenfahrt gestoppt: Ziel überschritten.');
        if(io.dockStraight&&(Math.abs((pose.x-target.x)*s-(pose.y-target.y)*c)>.035||Math.abs(wrap(pose.heading-axis))>.13))
          throw Error('Andocken gestoppt: Roboter ist neben dem Anfahrpfeil.');
        if(remaining<=Math.min(io.dockStraight?.008:.02,Math.abs(requested)*.1)||
          io.dockStraight&&direction>0&&remaining<.06&&io.contactSeen?.())return travelled;
        const sweep=io.dockFootprint?dockEntrySweep(pose,target):null;
        if(!(sweep?dockExitClear(base,sweep):io.dockStraight?dockSegmentFree(map,pose,target):segmentFree(map,pose,target)))
          throw Error('Gerade Strecke durch Live-Karte blockiert.');
        // A stopped wheel may need more torque to start against the funnel.
        // Drop back to contact speed as soon as the encoders show movement.
        const duty=sweep?(travelled<.004&&remaining>.025?78:remaining<.06?55:65):driveSpeeds.slow.maxDuty;
        const cp=Math.cos(pose.heading),sp=Math.sin(pose.heading);
         const obstacle=scanObstruction(scan,null,driveSpeeds.slow.maxDuty,direction,sweep?(x,y)=>
           sweep.some(p=>inExitFootprint(p,pose.x+x*cp-y*sp,pose.y+x*sp+y*cp)):undefined);
         if(obstacle===lidarCoverageMissing&&io.dockStraight&&direction>0&&remaining<.06)
           throw new DockVisibilityStop(travelled);
         if(obstacle)throw Error(obstacle);
        if(direction*((pose.x-progressPose.x)*c+(pose.y-progressPose.y)*s)>.01){
          progressPose=pose;lastProgress=at;
        }else if(at-lastProgress>1750)throw Error('Streckenfahrt gestoppt: kein Fahrfortschritt.');
        const lateral=-(pose.x-target.x)*s+(pose.y-target.y)*c;
        const trim=sweep?Math.round(Math.max(-10,Math.min(10,
          120*wrap(axis-pose.heading)-direction*420*lateral))):0;
        drive(direction*duty-trim,direction*duty+trim);
        await delay(50,undefined,{signal});
        continue;
      }
      if(distance(pose,travelCheckpoint)>=.12) {
        travelCheckpoint=pose;
        lastTravel=performance.now();
      } else if(at-lastTravel>=noProgressSeconds*1000) {
        throw new NoTravelProgress(`Seit ${noProgressSeconds} Sekunden kein Fahrfortschritt; Route und Ausweichmanöver führen nicht weiter`);
      }
      let blocked=!pivotRecovery&&!reversing&&!segmentFree(map,pose,targets[index]);
      // Distant changes need not interrupt a clear straight leg. Recheck both
      // the heading and intended path every tick, well beyond braking range.
      if(flow&&blocked&&motion==='forward'&&forwardDuty&&!bending&&!protectedPath&&
        !rugs.length&&!retry&&!assist&&!rescanTurn&&blockedSince===null&&!io.avoid&&
        !scanObstruction(scan,null,driveSpeeds.fast.maxDuty)){
        const target=targets[index],len=distance(pose,target);
        const bearing=Math.atan2(target.y-pose.y,target.x-pose.x);
        if(len>1.3&&Math.abs(wrap(bearing-pose.heading))<.08){
          const {segment}=navigationGrid(map,.08);
          const clear=(h:number)=>segment(pose,{x:pose.x+1.2*Math.cos(h),y:pose.y+1.2*Math.sin(h)});
          if(clear(pose.heading)&&clear(bearing))blocked=false;
        }
      }
      // A clear approach allows a bounded local dog-leg on this same control
      // tick. Never roll through a raw obstruction or skip protected waypoints.
       if(!hardware&&blocked&&motion==='forward'&&forwardDuty>0&&!protectedPath&&!rugs.length&&!io.avoid&&
        !rescanTurn&&blockedSince===null&&!scanObstruction(scan,null,forwardDuty)){
        const via=quickBypass(map,pose,targets[index]);
        if(via){
          targets=[...targets.slice(0,index),via,...targets.slice(index)];
          blocked=false;assist=null;
          io.route?.([pose,...targets.slice(index)]);
        }
      }
      if(blocked) {
        drive(0,0,'Neuplanung');
        motion=null;
        assist=null;
        rescanTurn=null;
         const now=performance.now();
         replanSince??=now;
         if(scan.observedAt!==blockedRouteScan){
           blockedRouteScan=scan.observedAt;
           blockedRouteScans++;
         }
        if(now-replanSince>=15_000){
          const {free,cell}=navigationGrid(map);
          const point=!free(cell(pose))?pose:goal&&!free(cell(goal))?goal:null;
          const original=navigationGrid(base);
          const source=point?(original.free(original.cell(point))?'durch Live-LiDAR oder Bewegungspuffer':'bereits in der Ausgangskarte'):'';
          const reason=point?`${point===pose?'Startbereich':'Zielbereich'} blockiert (${source})`:'kein durchgängiger Korridor';
          throw new Error(`Live-Karte: kein sicherer Weg zum Ziel; ${reason}`);
        }
         // Stop at once, but keep the current route through brief LiDAR changes.
         if(hardware&&(blockedRouteScans<3||now-replanSince<350)||
           scan.observedAt===replanScan||now-lastPlan<(hardware?500:120)) {
          await delay(50,undefined,{signal});
          continue;
        }
        replanScan=scan.observedAt;
        lastPlan=now;
        // A newly detected obstacle may be partially occluded. Prefer a wider
        // arc until the LiDAR has seen the far side, without banning narrow paths.
        const planned=goal&&(hardware?await replanCorridor(map,pose,goal,.32,signal):corridor(map,pose,goal,.32));
        if(planned) {
          targets=plan(pose,planned);
          protectedPath=targets!==planned;
           index=0;
           replanSince=null;
           blockedRouteScan=null;
           blockedRouteScans=0;
          io.route?.([pose,...targets]);
          // Re-read sensors after planning, never move on an old scan.
          continue;
        } else {
          await delay(50,undefined,{signal});
          continue;
        }
       } else {
         replanSince=null;
         blockedRouteScan=null;
         blockedRouteScans=0;
       }
      if(pivotRecovery) {
        const {from,ahead,until,duty}=pivotRecovery;
        const offset=(pose.x-from.x)*Math.cos(from.heading)+(pose.y-from.y)*Math.sin(from.heading);
        const lateral=Math.abs((pose.y-from.y)*Math.cos(from.heading)-(pose.x-from.x)*Math.sin(from.heading));
        if(offset>=pivotRecoveryDistance||performance.now()>=until||lateral>.035||
          Math.abs(wrap(pose.heading-from.heading))>.12||!segmentFree(map,pose,ahead)||scanObstruction(scan,null,duty)) {
          drive(0,0);
          pivotRecovery=null;
          if(offset>=pivotRecoveryDistance) blockedSince=null;
        } else drive(duty,duty);
        await delay(50,undefined,{signal});
        continue;
      }
      if(reversing) {
        const now=performance.now();
        const {from,boostRetry}=reversing;
        const offset=(from.x-pose.x)*Math.cos(from.heading)+(from.y-pose.y)*Math.sin(from.heading);
        const sideways=Math.abs((pose.x-from.x)*Math.sin(from.heading)-(pose.y-from.y)*Math.cos(from.heading));
        const deviated=sideways>.035||Math.abs(wrap(pose.heading-from.heading))>.12;
        if(!deviated&&offset>=reverseDistance) {
          drive(0,0);
          await delay(250,undefined,{signal});
          reversing=null;
          if(boostRetry) retry={until:performance.now()+3500,distance:displacement+offset+.12};
          motion=null;
          continue;
        }
        const reach=reverseDistance+.04;
        const rear={x:from.x-reach*Math.cos(from.heading),y:from.y-reach*Math.sin(from.heading)};
        const problem=deviated?'Roboter weicht von der geraden Linie ab':
          now>=reversing.until?'Rückwärts kein ausreichender Fortschritt':
          !segmentFree(map,pose,rear)?'Rückweg durch Live-Karte blockiert':
          scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1);
        if(problem) {
          drive(0,0);
          if(boostRetry) throw new Error(`Rücksetzen abgebrochen: ${problem}`);
          // Recheck the intended route from rest. Do not repeat the optional retreat.
          reversing=null;
          blockedSince=now;
          clearScans=0;
          lastRecoveryScan=scan.observedAt;
          await delay(250,undefined,{signal});
          continue;
        }
        const duty=-driveSpeeds.slow.maxDuty;
        drive(duty,duty);
        await delay(50,undefined,{signal});
        continue;
      }
      const sinceFix=displacement-lastFix;
      const beforeCorner=index+1<targets.length&&distance(pose,targets[index])<.95;
      const rollingClear=(p:Pose)=>segmentFree(map,p,{
        x:p.x+.45*Math.cos(p.heading),y:p.y+.45*Math.sin(p.heading)
      },.055);
       if(!initialEstimate&&rollingFix&&sinceFix>=(beforeCorner?.14:.45)&&motion==='forward'&&forwardDuty&&
        !protectedPath&&!rugs.length&&!io.floorPhoto&&!rescanTurn&&!retry&&!assist&&blockedSince===null&&
        distance(pose,targets[index])>.22&&rollingClear(pose)&&!scanObstruction(scan,null,forwardDuty)){
        const fix=rollingFix.moving(scan,wheels.observedAt,pose,match);
        // Continue beyond two rolling updates only when independent scan
        // matches agree with odometry to within 1 cm and 0.01 radians.
        if(fix&&sinceFix>=(beforeCorner?.18:.56)&&(!bending&&rollingFixes<2||distance(pose,fix)<=.01&&Math.abs(wrap(fix.heading-pose.heading))<=.01)&&
          segmentFree(map,fix,targets[index])&&rollingClear(fix)){
          origin=wheels.pose!;
          anchor=pose=fix;
          local=localSpace(map,pose);
          lastFix=displacement;
          rollingFixes++;
          rollingFix.reset();
          io.pose(pose);
        }
      }else rollingFix?.reset();
      if(!protectedPath&&index+1<targets.length&&!rescanTurn&&blockedSince===null) {
        // A live opening can make an old detour unnecessary. Near a waypoint,
        // prefer the clear onward leg over pivoting to hit its exact center.
        const nearWaypoint=distance(pose,targets[index])<=.15;
        for(let i=targets.length-1;i>index;i--) {
          const point=targets[i];
          const bearing=Math.atan2(point.y-pose.y,point.x-pose.x);
          if(!nearWaypoint&&Math.abs(wrap(bearing-pose.heading))>.12) continue;
          if(!segmentFree(shortcuts,pose,point,.12)) continue;
          index=i;
          io.route?.([pose,...targets.slice(index)]);
          break;
        }
      }
      const target=targets[index],final=index===targets.length-1;
      // Pivots rotate about the axle, not the rearward LiDAR. Aim the axle at
      // its final position so that aligning the heading cannot undo arrival.
      const axle={x:pose.x+lidarBehindAxle*Math.cos(pose.heading),y:pose.y+lidarBehindAxle*Math.sin(pose.heading)};
      const aim=final&&terminal?terminal:target;
      const align=final&&alignAtGoal;
      const remaining=align?distance(aim,axle):distance(target,pose);
      const preview:ReturnType<typeof cornerAim>=flow&&curves&&!final&&!protectedPath&&!rugs.length&&!retry&&!assist&&
        !rescanTurn&&blockedSince===null&&motion==='forward'&&forwardDuty>0&&
        (!hardware||bending||distance(pose,progressPose)>.01||performance.now()-lastRolling<=140)&&
        performance.now()-lastProgress<350&&!scanObstruction(scan,null,driveSpeeds.fast.maxDuty)
        ?cornerAim(map,pose,target,targets[index+1],scan):undefined;
      const bend:ReturnType<typeof cornerAim>=preview&&!scanObstruction(scan,preview.error)&&local.clear(preview.left,preview.right)?preview:undefined;
      if(bend&&remaining<.22&&segmentFree(map,pose,targets[index+1],.035)){
        index++;
        io.route?.([pose,...targets.slice(index)]);
        continue;
      }
      const clearNext=!final&&remaining<.10&&segmentFree(map,pose,targets[index+1]);
      // Hysteresis: a small localization correction during the final pivot
      // must not send us back toward a point only centimetres away.
       // Reserve the LiDAR offset caused by the allowed heading error.
       // Otherwise a small scan correction can send the axle past the
       // target and trigger an entire extra revolution to approach it again.
       const arrivalRadius=io.preciseArrival?positionTolerance:
         Math.max(.024,positionTolerance-lidarBehindAxle*headingTolerance);
       aligning=align&&remaining<=Math.min(positionTolerance,aligning?positionTolerance:arrivalRadius)&&
         (distance(target,pose)<=positionTolerance||Math.abs(wrap(target.heading-pose.heading))>headingTolerance);
      const arrived=align?aligning:final?remaining<=positionTolerance:clearNext||remaining<.022;
      const reference=!align&&remaining<.19?pose:axle;
      const bearing=Math.atan2(aim.y-reference.y,aim.x-reference.x);
      // Avoid pivoting into a wall to correct a few millimetres of lateral
      // error while the axle is still moving directly into the arrival disk.
      const finishStraight=final&&remaining<(align?.105:.40)&&Math.abs(wrap(bearing-pose.heading))<1.1&&
         Math.abs(Math.sin(bearing-pose.heading)*distance(aim,reference))<(align&&!io.preciseArrival?.023:Math.min(.035,positionTolerance*.75))&&
        (align||segmentFree(map,pose,{x:pose.x+remaining*Math.cos(pose.heading),y:pose.y+remaining*Math.sin(pose.heading)}));
       // If the robot is already aligned with a clear leg, don't let small
       // changes in the clearance score turn it away from that leg.
       const reach=Math.min(.30,remaining);
       const straightAhead=hardware&&!protectedPath&&remaining>.30&&Math.abs(wrap(bearing-pose.heading))<=.12&&
         local.clear(1,1)&&segmentFree(map,pose,{
           x:pose.x+reach*Math.cos(pose.heading),y:pose.y+reach*Math.sin(pose.heading)
         });
       const heading=arrived?target.heading:finishStraight||straightAhead?pose.heading:local.steering(bearing,remaining);
      const delta=wrap(heading-pose.heading);
      let error:number=bend?.error??(align&&remaining<.1?local.alignment(delta):delta);
       const aligned=align&&Math.abs(wrap(target.heading-pose.heading))<=headingTolerance&&distance(target,pose)<=positionTolerance;
      if(aligned||arrived&&!align) {
        drive(0,0,final?'Ziel':'Wegpunkt');
        assist=null;
        motion=null;
        if(final&&!settling){
          settling=true;
          await delay(200,undefined,{signal});
          continue;
        }
        index++;
        continue;
      }
      settling=false;
      const now=performance.now();
      // Keep rolling through small tracking errors on a clear leg. Check the
      // actual heading, not the desired one, and leave the final approach precise.
      if(!localYaw&&flow&&motion==='forward'&&!arrived&&!bend&&!bending&&!protectedPath&&!retry&&!assist&&
        !rescanTurn&&blockedSince===null&&remaining>.55&&Math.abs(error)<=.20&&
        Math.abs(Math.sin(wrap(bearing-pose.heading))*distance(aim,reference))<=.06) {
        const ahead={
          x:pose.x+.30*Math.cos(pose.heading),
          y:pose.y+.30*Math.sin(pose.heading)
        };
        const {segment}=navigationGrid(map,.035);
        if(segment(pose,ahead)&&segment(ahead,target))error=0;
      }
      // Permit a new recovery at a different obstacle on a longer trip.
      const canRetreat=lastRetreat===null||distance(pose,lastRetreat)>.60;
      const precise=alignAtGoal||targets.length>1;
      let turning:boolean=arrived||Math.abs(error)>(motion==='turn'?(precise?.126:.12):(precise?.14:.22));
      if(turning&&!arrived&&motion==='forward'&&Math.abs(error)<=(precise?.145:.30)&&remaining>.30) {
        // Avoid braking for a small correction when the actual heading still
        // has a clear approach. Recheck the projected leg on every tick.
        const ahead={
          x:pose.x+.30*Math.cos(pose.heading),
          y:pose.y+.30*Math.sin(pose.heading)
        };
        if(segmentFree(map,pose,ahead)&&segmentFree(map,ahead,target)) turning=false;
      }
      if(rescanTurn) {
        const remainingTurn=wrap(rescanTurn.heading-pose.heading);
        if(Math.abs(remainingTurn)>.045&&now<rescanTurn.until&&canRescanByTurning(map,scan,pose,remainingTurn)) {
          drive(...pivotWheelDuty(remainingTurn));
        } else {
          drive(0,0);
          rescanTurn=null;
          lastRecoveryScan=scan.observedAt;
        }
        await delay(50,undefined,{signal});
        continue;
      }
      // A free disk covers the axle sweep
      // between updates; never replace the normal scan or stopping checks.
      // Correct lateral drift while there is room to steer into a point goal.
      // Waiting until the last 40 cm would require a pivot instead.
      const approach=final&&!align&&remaining<1&&remaining>.55&&Math.abs(error)>.06&&
        Math.abs(Math.sin(bearing-pose.heading)*distance(aim,reference))>.03&&
        (distance(pose,progressPose)>.01||now-lastRolling<=140);
      const followBend=(bending||approach||localYaw)&&flow&&curves&&motion==='forward'&&forwardDuty>0&&now-lastProgress<350&&
        !bend&&!arrived&&!protectedPath&&!rugs.length&&!retry&&!assist&&blockedSince===null&&
        remaining>.55&&Math.abs(error)>.045&&Math.abs(error)<.40&&
        !scanObstruction(scan,error)&&!scanObstruction(scan,null,driveSpeeds.fast.maxDuty)
        ?checkedArc(pose,scan,error,remaining,navigationGrid(map,.035).segment):undefined;
      const smooth=bend??followBend;
      const arc:[number,number]|null=smooth?[smooth.left,smooth.right]:curves&&(!hardware||motion==='forward'&&forwardDuty>0&&(bending||distance(pose,progressPose)>.01||now-lastRolling<=140))&&!protectedPath&&!rugs.length&&!retry&&!assist&&blockedSince===null&&
        !arrived&&remaining>.42&&Math.abs(error)>(bending?.045:.115)&&Math.abs(error)<.40&&
        motion!=='turn'&&now-lastProgress<350&&local.openDisk()&&
        scan.ranges.every(r=>r===null||r>.36)&&!scanObstruction(scan,error)&&
        !scanObstruction(scan,null,driveSpeeds.fast.maxDuty)
        ?pursuit(error,remaining):null;
      if(arc)turning=false;
      if(turning||motion!=='forward'||(assist&&(now>=assist.until||displacement>=assist.distance))) assist=null;
      const stalledFor=motion==='forward'&&!turning?now-lastProgress:0;
      const recoveryDuty=stalledFor>=850?driveSpeeds.fast.maxDuty:
        stalledFor>=400?driveSpeeds.normal.maxDuty:driveSpeeds.slow.maxDuty;
      if(retry&&(now>=retry.until||displacement>=retry.distance)) retry=null;
      let duty=retry&&!turning?driveSpeeds.fast.maxDuty:Math.max(recoveryDuty,assist?.duty??0);
      const rolling=motion==='forward'&&distance(pose,progressPose)>.01;
      if(!turning&&rolling&&Math.abs(error)<=.12) {
        // Use the higher profile only with enough room to slow down at the next waypoint.
        for(const [minimum,profile] of [[fastDistance,driveSpeeds.fast],[normalDistance,driveSpeeds.normal]] as const) {
          if(remaining>=minimum&&profile.maxDuty>duty&&!scanObstruction(scan,null,profile.maxDuty)) {
            duty=profile.maxDuty;
            break;
          }
        }
      }
      if(!turning&&!rolling&&Math.abs(error)<=.12) {
        // A restart in open space should clear static friction immediately.
        // Never pulse repeatedly at a blockage or bypass scan/segment checks.
        const clearStart=ramp&&!protectedPath&&!rugs.length&&!retry&&!assist&&blockedSince===null&&
          motion===null&&remaining>.60&&local.openDisk()&&scan.ranges.every(r=>r===null||r>.36);
        const fastStart=motion===null&&(remaining>1||clearStart)&&segmentFree(map,pose,{
          x:pose.x+.45*Math.cos(pose.heading),y:pose.y+.45*Math.sin(pose.heading)
        })&&!scanObstruction(scan,null,driveSpeeds.fast.maxDuty);
        const heldDuty=fastStart||remaining>fastDistance&&forwardDuty===driveSpeeds.fast.maxDuty?driveSpeeds.fast.maxDuty:
          remaining>.75||remaining>normalDistance&&forwardDuty===driveSpeeds.normal.maxDuty?driveSpeeds.normal.maxDuty:0;
        if(heldDuty>duty&&!scanObstruction(scan,null,heldDuty)) duty=heldDuty;
      }
      // Require fresh wheel samples confirming no launch. A stale report,
      // normal rolling or a known obstacle must not trigger earlier assistance.
      if(ramp&&!turning&&!arc&&!retry&&!assist&&!protectedPath&&!rugs.length&&blockedSince===null){
        straightStart??={pose,stamp:wheels.observedAt};
        const age=wheels.observedAt-straightStart.stamp;
        if(age>=200&&age<400&&stalledFor>=200&&forwardDuty>0&&
          duty===driveSpeeds.slow.maxDuty&&distance(pose,straightStart.pose)<.003&&
          Math.abs(wrap(pose.heading-straightStart.pose.heading))<.015&&remaining>.12&&
          !scanObstruction(scan,null,driveSpeeds.normal.maxDuty))duty=driveSpeeds.normal.maxDuty;
      }
      // Never ramp from rest or weaken breakaway, retry, carpet or safety
      // commands. Use only profiles understood by the bridge's speed loop.
      if(rolling&&forwardDuty&&!bending)lastRolling=now;
      if(ramp&&now-lastRolling<=100&&!turning&&!arc&&!bending&&!retry&&!assist&&!protectedPath&&!rugs.length&&
        forwardDuty>0&&motion==='forward'&&stalledFor<200&&duty===driveSpeeds.fast.maxDuty){
        const accelerating=rolling&&forwardDuty===driveSpeeds.slow.maxDuty;
        // lastFix tracks the wheel-only fallback. With continuous fusion
        // it stays at zero even when LiDAR fixes arrive throughout the leg.
        const cruise=fused&&estimate&&!io.preciseArrival&&remaining>.50&&Math.abs(error)<=.12&&
          rollingClear(pose)&&!scanObstruction(scan,null,driveSpeeds.fast.maxDuty);
        const compulsoryStop=sinceFix>=.72&&!cruise;
        if(accelerating||compulsoryStop)duty=driveSpeeds.normal.maxDuty;
      }
      // When reducing speed, still protect the stopping distance of the last command.
      if(arc)duty=Math.max(...arc);
      const safeCommand=turning?local.clear(...pivotWheelDuty(error)):local.clear(duty,duty);
      const obstruction=!safeCommand?'Bewegungsbereich zu eng: Abstand zum Hindernis':turning
        ?scanObstruction(scan,error)||(forwardDuty?scanObstruction(scan,null,forwardDuty):null)
        :scanObstruction(scan,null,Math.max(duty,forwardDuty));
      if(obstruction||blockedSince!==null) {
        if(hardware&&driving&&obstruction)console.info('Navigation: Stopp',obstruction,turning?'Drehung':'Vorwärtsfahrt');
        drive(0,0,safeCommand?'LiDAR':'Kartenabstand');
        motion=null;
        assist=null;
        if(blockedSince===null) {
          blockedSince=now;
          clearScans=0;
        }
        if(obstruction) clearScans=0;
        if(scan.observedAt!==lastRecoveryScan) {
          lastRecoveryScan=scan.observedAt;
          if(!obstruction) clearScans++;
        }
        const waited=now-blockedSince;
        // A nearby side return can block a pivot while the straight approach is still clear.
        if(turning&&!arrived&&obstruction&&waited>=500&&local.clear(1,1)) {
          pivotRecovery=forwardRecovery(pose,target,scan,now);
          if(pivotRecovery) continue;
        }
        if(obstruction&&waited>=1000&&displacement-lastTurnAt>=.12) {
          const preferred=error<0?-.18:.18;
          const turn=[preferred,-preferred].find(angle=>local.clear(...pivotWheelDuty(angle))&&canRescanByTurning(map,scan,pose,angle));
          if(turn!==undefined) {
            rescanTurn={heading:wrap(pose.heading+turn),until:now+650};
            lastTurnAt=displacement;
          }
        }
        if(obstruction&&!rescanTurn&&waited>=1800&&canRetreat&&local.clear(-1,-1)&&
          !scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1)&&reverseIsMapped(map,pose)) {
          lastRetreat=pose;
          reversing={from:pose,until:now+3000,boostRetry:false};
          blockedSince=null;
          continue;
        }
        if(clearScans<2) {
          if(waited>=5000) throw new Error(obstruction??'LiDAR: Fahrbereich nicht zuverlässig frei');
          await delay(50,undefined,{signal});
          continue;
        }
        blockedSince=null;
      }
      const nextMotion:'turn'|'forward'=turning?'turn':'forward';
      const progressed=turning?Math.abs(wrap(pose.heading-progressPose.heading))>.05:distance(pose,progressPose)>.01;
      if(nextMotion!==motion||progressed) {
        lastProgress=now;
        progressPose=pose;
        motion=nextMotion;
      }
      if(turning&&now-lastProgress>1500) {
        drive(0,0);
        pivotRecovery=arrived?null:forwardRecovery(pose,target,scan,now);
        if(pivotRecovery) {
          await delay(250,undefined,{signal});
          continue;
        }
        if(!canRetreat||!reverseIsMapped(map,pose)||scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1)) {
          throw new Error('Räder melden beim Drehen keine Bewegung; Rückweg nicht sicher verfügbar');
        }
        lastRetreat=pose;
        reversing={from:pose,until:now+3000,boostRetry:false};
        motion=null;
        await delay(250,undefined,{signal});
        continue;
      }
      if(!turning&&!progressed&&stalledFor>=1750) {
        drive(0,0);
        // A wheel can lose traction at a threshold. Try a short, checked
        // straight crossing before giving up ground or turning on the edge.
        pivotRecovery=distance(pose,travelCheckpoint)>=.02?forwardRecovery(pose,target,scan,now,true):null;
        if(pivotRecovery) {
          await delay(250,undefined,{signal});
          continue;
        }
        if(!canRetreat) throw new Error('Auch nach Rücksetzen und erneutem Anlauf kein Fortschritt');
        if(!reverseIsMapped(map,pose)||scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1)) {
          throw new Error('Kein Fortschritt bei maximaler Leistung; Rückweg nicht sicher frei');
        }
        lastRetreat=pose;
        reversing={from:pose,until:now+3000,boostRetry:true};
        assist=null;
        motion=null;
        await delay(250,undefined,{signal});
        continue;
      }
      if(turning) {
        // A brief breakaway pulse for a stalled fine correction on a marked rug.
        // Never exceed the existing ceiling or bypass the swept-footprint check.
        const stuck=now-lastProgress;
        const fine=Math.abs(error)<=.30;
        const pulse=fine&&stuck>=500&&stuck<650&&rugs.some(r=>inside(pose,r.vertices));
        const boost=(pulse||!fine&&stuck>=500)&&canRescanByTurning(map,scan,pose,error);
        const magnitude=boost?driveSpeeds.fast.maxDuty:fine?driveSpeeds.fast.pivotDuty:navigationPivotDuty;
        drive(...pivotWheelDuty(error,magnitude));
        if(arrived&&align&&fine){
          // Do not hold a fine alignment command across stale encoder frames.
          await delay(50,undefined,{signal});drive(0,0);
          await delay(150,undefined,{signal});continue;
        }
      } else {
        // Keep the successful boost briefly to get both wheels across the edge.
        if(progressed&&recoveryDuty>(assist?.duty??driveSpeeds.slow.maxDuty)) {
          assist={duty:recoveryDuty,until:now+1200,distance:displacement+.12};
        }
        // Equal profile commands engage the bridge's calibrated wheel-speed balance.
        if(arc)drive(...arc);else drive(duty,duty);
      }
      await delay(50,undefined,{signal});
    }
    return displacement;
  } finally {
    photoStop?.abort();
    drive(0,0,'Fahrtende');
    if(hardware)console.info('Navigation: Stopps nach Grund',JSON.stringify(stops));
  }
}
