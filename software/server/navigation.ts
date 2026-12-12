import {setTimeout as sleep} from 'node:timers/promises';
import type {Help} from './recovery.ts';
import type {ScanSample,WheelSample} from './hardware.ts';
import type {Grid,Pose,Revision} from './schema.ts';
import {carpetPlan} from './carpet.ts';
import {inside,route,segmentFree,smoothPath} from './planning.ts';
import {driveSpeeds,pivotWheelDuty} from '../drive-speed.ts';
import {scanMatcher} from './scan-map.ts';
import {clearance,inChassis,lidarBehindAxle} from './chassis.ts';
import {liveMap} from './live-map.ts';

const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const distance=(a:Pick<Pose,'x'|'y'>,b:Pick<Pose,'x'|'y'>)=>Math.hypot(a.x-b.x,a.y-b.y);

// On XPlorer's side-mounted LD19, short reflections remain immediately after
// the four CAD-masked tray supports. These bins contribute no clearance evidence.
const supportEchoBins=[[29,33],[161,164],[230,233],[318,322]];

export function scanObstruction(scan:ScanSample,turn:number|null,forwardDuty:number=driveSpeeds.slow.maxDuty,direction:1|-1=1) {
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
    const swept=turn===null
      ?x*direction>=0&&x*direction<=forwardReach&&Math.abs(y)<=.1125+margin
      :inChassis(x,y,margin)||sweep.some(({cos,sin})=>
        inChassis((x-lidarBehindAxle)*cos+y*sin+lidarBehindAxle,-(x-lidarBehindAxle)*sin+y*cos,margin));
    if(swept) return `LiDAR: Hindernis im Fahrbereich (${Math.round(range*100)} cm vom Sensor)`;
    sectors.add(Math.floor((angle+Math.PI)/(Math.PI/6)));
  }
  const covered=turn===null?(direction===1?[4,5,6,7]:[10,11,0,1]).every(sector=>sectors.has(sector)):sectors.size>=10;
  return covered?null:'LiDAR: Fahrbereich nicht ausreichend sichtbar';
}

const reverseDistance=.15;
const pivotRecoveryDistance=.12;
const navigationPivotDuty=156;

function reverseIsMapped(map:Revision,pose:Pose) {
  const distance=reverseDistance+.04;
  const steps=Math.ceil(distance/(map.grid.resolution/2));
  for(let i=1;i<=steps;i++) {
    const offset=distance*i/steps;
    const next={...pose,x:pose.x-offset*Math.cos(pose.heading),y:pose.y-offset*Math.sin(pose.heading)};
    if(!route(map,next,()=>true)) return false;
  }
  return true;
}

function canRescanByTurning(map:Revision,scan:ScanSample,pose:Pose,turn:number) {
  if(scanObstruction(scan,turn+.07*Math.sign(turn))) return false;
  for(const fraction of [.33,.67,1]) {
    const heading=pose.heading+(turn+.07*Math.sign(turn))*fraction;
    const sweptPose={
      x:pose.x+lidarBehindAxle*(Math.cos(pose.heading)-Math.cos(heading)),
      y:pose.y+lidarBehindAxle*(Math.sin(pose.heading)-Math.sin(heading)),heading
    };
    if(!route(map,sweptPose,()=>true)) return false;
  }
  return true;
}

type NavigationIO={
  clock?:{now:()=>number;advance:(ms:number)=>Promise<void>};
  help?:Help;
  failure?:{goal:Pose;error:Error};
  read:()=>Promise<{wheels:WheelSample;scan:ScanSample}>;
  drive:(left:number,right:number)=>void;
  pose:(pose:Pose)=>void;
  route?:(points:Pose[])=>void;
  waitForResume?:()=>Promise<number>;
};
export async function driveRoute(map:Revision,start:Pose,path:Pose[],signal:AbortSignal,io:NavigationIO,alignAtGoal=true,localizationGrid:Grid=map.grid) {
  let pose=start,originalSegment:string|undefined;
  const goal=io.failure?.goal??path.at(-1);
  const track={...io,read:async()=>{
    const sample=await io.read();
    originalSegment??=sample.wheels.pose?.segment;
    if(sample.wheels.pose?.segment!==originalSegment)throw new Error('Wheel odometry reset');
    return sample;
  },pose:(p:Pose)=>{pose=p;io.pose(p);}};
  try {
    if(io.failure){io.drive(0,0);throw io.failure.error;}
    return await runRoute(map,start,path,signal,track,alignAtGoal,localizationGrid);
  }
  catch(error){
    // runRoute's finally has already stopped both wheels. Never auto-retry sensor faults.
    if(!io.help||!goal||signal.aborted||!(error instanceof Error))throw error;
    const decision=await io.help({error:error.message,pose,goal,revision:map.id},signal);
    signal.throwIfAborted();
    if(decision==='stop'||!/^(Kein erreichbarer Weg zum Ziel|Seit 22 Sekunden|Live-Karte: kein sicherer Weg|LiDAR: Hindernis|Auch nach Rücksetzen|Kein Fortschritt bei maximaler Leistung|Räder melden beim Drehen)/.test(error.message))throw error;
    await io.waitForResume?.();
    const match=scanMatcher(localizationGrid),live=liveMap(map);
    let last=-1;
    for(let i=0;i<2;i++){
      if(io.clock)await io.clock.advance(200);else await sleep(200,undefined,{signal});
      const {scan,wheels}=await track.read();
      const fix=match(scan,pose)?.pose;
      if(scan.yaw===null||!fix||!wheels.pose?.calibrated||scan.observedAt<=last||distance(fix,pose)>.08||Math.abs(wrap(fix.heading-pose.heading))>.12)throw new Error('Bergung: Position nicht bestätigt');
      pose=fix;last=scan.observedAt;live.update(scan,pose);
    }
    signal.throwIfAborted();
    const leg=(from:Pose,to:Pose)=>{
      const steps=route(live.map,from,p=>distance(p,to)<=map.grid.resolution*Math.SQRT1_2);
      if(!steps||!segmentFree(live.map,steps.at(-1)??from,to))throw new Error('Bergung: kein freier Weg');
      return smoothPath(live.map,from,[...steps,to]);
    };
    const side=decision==='left'?1:-1;
    const via=decision==='retry'?pose:{...pose,x:pose.x-side*.32*Math.sin(pose.heading),y:pose.y+side*.32*Math.cos(pose.heading)};
    const escape=via===pose?[]:leg(pose,via);
    const onward=leg(via,goal);
    // Do not let the normal waypoint shortcut skip the requested escape maneuver.
    let escapeDistance=0;
    if(escape.length){
      io.route?.([pose,...escape,...onward]);
      escapeDistance=await runRoute(live.map,pose,escape,signal,track,false,localizationGrid);
      signal.throwIfAborted();
    }
    const next=escape.length?leg(pose,goal):onward;
    io.route?.([pose,...next]);
    return escapeDistance+await runRoute(live.map,pose,next,signal,track,alignAtGoal,localizationGrid);
  }
}

async function runRoute(map:Revision,start:Pose,path:Pose[],signal:AbortSignal,io:NavigationIO,alignAtGoal:boolean,localizationGrid:Grid) {
  const performance=io.clock??globalThis.performance;
  const delay=(ms:number,_:undefined,opts:{signal:AbortSignal})=>io.clock?io.clock.advance(ms):sleep(ms,undefined,opts);
  const match=scanMatcher(localizationGrid);
  const live=liveMap(map);
  map=live.map;
  const goal=path.at(-1);
  const {wheels}=await io.read();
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
  let targets=carpetPlan(map,start,path);
  let protectedPath=targets!==path;
  if(protectedPath)io.route?.([start,...targets]);
  let pose=start,displacement=0,lastFix=0,lastProgress=performance.now(),progressPose=start;
  let travelCheckpoint=start,lastTravel=lastProgress;
  let deadline=lastProgress+240_000;
  const positionTolerance=Math.min(.05,map.grid.resolution);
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
  let replanSince:number|null=null;
  let replanScan:number|null=null;
  let forwardDuty=0;
  const drive=(left:number,right:number)=>{
    forwardDuty=left===right?Math.max(0,left):0;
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
      const {scan,wheels}=await io.read();
      if(performance.now()>deadline) throw new Error('Maximum navigation time exceeded');
      const next=wheelPose(wheels.pose!);
      live.update(scan,next);
      displacement+=distance(pose,next);
      pose=next;
      io.pose(pose);
      if(distance(pose,travelCheckpoint)>=.12) {
        travelCheckpoint=pose;
        lastTravel=performance.now();
      } else if(performance.now()-lastTravel>=22_000) {
        throw new Error('Seit 22 Sekunden kein Fahrfortschritt; Route und Ausweichmanöver führen nicht weiter');
      }
      if(!pivotRecovery&&!reversing&&!segmentFree(map,pose,targets[index])) {
        drive(0,0);
        motion=null;
        assist=null;
        rescanTurn=null;
        const now=performance.now();
        if(replanSince===null) {
          replanSince=now;
          replanScan=scan.observedAt;
        }
        if(now-replanSince>=15_000) throw new Error('Live-Karte: kein sicherer Weg zum Ziel; Hindernis bleibt bestehen');
        // Brake immediately, but wait for a fresh scan before committing to
        // a detour. A single changing map cell should not trigger a pivot.
        if(scan.observedAt===replanScan) {
          await delay(50,undefined,{signal});
          continue;
        }
        replanScan=scan.observedAt;
        // Leave room for pivot sweep and odometry drift when a wider route exists.
        const plan=(extra:number)=>{
          const steps=goal&&route(map,pose,p=>distance(p,goal)<=map.grid.resolution*Math.SQRT1_2,extra);
          if(steps&&segmentFree(map,steps.at(-1)??pose,goal!,extra))return smoothPath(map,pose,[...steps,goal!],extra);
        };
        const planned=plan(.12)??plan(0);
        if(planned) {
          targets=carpetPlan(map,pose,planned);
          protectedPath=targets!==planned;
          index=0;
          replanSince=null;
          io.route?.([pose,...targets]);
        } else {
          await delay(50,undefined,{signal});
          continue;
        }
      } else replanSince=null;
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
      if(displacement-lastFix>=.8) {
        drive(0,0);
        await delay(500,undefined,{signal});
        let candidate:Pose|null=null;
        let confirmed:Pose|null=null;
        let observedAt:number|null=null;
        for(let attempt=0;attempt<5;attempt++) {
          if(attempt) await delay(150,undefined,{signal});
          const sample=await io.read();
          const stoppedPose=wheelPose(sample.wheels.pose!);
          if(sample.scan.observedAt===observedAt) continue;
          observedAt=sample.scan.observedAt;
          const fix=match(sample.scan,stoppedPose)?.pose??null;
          if(fix&&candidate&&distance(candidate,fix)<=.15&&Math.abs(wrap(candidate.heading-fix.heading))<=.15) {
            confirmed=fix;
            origin=sample.wheels.pose!;
            break;
          }
          candidate=fix;
        }
        if(!confirmed) throw new Error('LiDAR konnte die Radposition nicht bestätigen');
        anchor=pose=confirmed;
        lastFix=displacement;
        lastProgress=performance.now();
        progressPose=pose;
        motion=null;
        assist=null;
        io.pose(pose);
        continue;
      }
      if(!protectedPath&&index+1<targets.length&&!rescanTurn&&blockedSince===null) {
        // A live opening can make an old detour unnecessary. Near a waypoint,
        // prefer the clear onward leg over pivoting to hit its exact center.
        const nearWaypoint=distance(pose,targets[index])<=.15;
        for(let i=targets.length-1;i>index;i--) {
          const point=targets[i];
          const bearing=Math.atan2(point.y-pose.y,point.x-pose.x);
          if(!nearWaypoint&&Math.abs(wrap(bearing-pose.heading))>.12) continue;
          if(!segmentFree(shortcuts,pose,point,.08)) continue;
          index=i;
          io.route?.([pose,...targets.slice(index)]);
          break;
        }
      }
      const target=targets[index],remaining=distance(target,pose);
      const arrived=remaining<=positionTolerance;
      const heading=arrived?target.heading:Math.atan2(target.y-pose.y,target.x-pose.x);
      const error=wrap(heading-pose.heading);
      const final=index===targets.length-1;
      if(arrived&&(!final||!alignAtGoal||Math.abs(error)<=.12)) {
        drive(0,0);
        assist=null;
        motion=null;
        index++;
        continue;
      }
      const now=performance.now();
      // Permit a new recovery at a different obstacle on a longer trip.
      const canRetreat=lastRetreat===null||distance(pose,lastRetreat)>.60;
      let turning:boolean=arrived||Math.abs(error)>(motion==='turn'?.12:.22);
      if(turning&&!arrived&&motion==='forward'&&Math.abs(error)<=.30&&remaining>.30) {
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
      if(turning||motion!=='forward'||(assist&&(now>=assist.until||displacement>=assist.distance))) assist=null;
      const stalledFor=motion==='forward'&&!turning?now-lastProgress:0;
      const recoveryDuty=stalledFor>=850?driveSpeeds.fast.maxDuty:
        stalledFor>=400?driveSpeeds.normal.maxDuty:driveSpeeds.slow.maxDuty;
      if(retry&&(now>=retry.until||displacement>=retry.distance)) retry=null;
      let duty=retry&&!turning?driveSpeeds.fast.maxDuty:Math.max(recoveryDuty,assist?.duty??0);
      const rolling=motion==='forward'&&distance(pose,progressPose)>.01;
      if(!turning&&rolling&&Math.abs(error)<=.12) {
        // Use the higher profile only with enough room to slow down at the next waypoint.
        for(const [minimum,profile] of [[.45,driveSpeeds.fast],[.30,driveSpeeds.normal]] as const) {
          if(remaining>=minimum&&profile.maxDuty>duty&&!scanObstruction(scan,null,profile.maxDuty)) {
            duty=profile.maxDuty;
            break;
          }
        }
      }
      if(!turning&&!rolling&&Math.abs(error)<=.12) {
        const fastStart=motion===null&&remaining>1&&segmentFree(map,pose,{
          x:pose.x+.45*Math.cos(pose.heading),y:pose.y+.45*Math.sin(pose.heading)
        })&&!scanObstruction(scan,null,driveSpeeds.fast.maxDuty);
        const heldDuty=fastStart||remaining>.45&&forwardDuty===driveSpeeds.fast.maxDuty?driveSpeeds.fast.maxDuty:
          remaining>.75||remaining>.30&&forwardDuty===driveSpeeds.normal.maxDuty?driveSpeeds.normal.maxDuty:0;
        if(heldDuty>duty&&!scanObstruction(scan,null,heldDuty)) duty=heldDuty;
      }
      // When reducing speed, still protect the stopping distance of the last command.
      const obstruction=turning
        ?scanObstruction(scan,error)||(forwardDuty?scanObstruction(scan,null,forwardDuty):null)
        :scanObstruction(scan,null,Math.max(duty,forwardDuty));
      if(obstruction||blockedSince!==null) {
        drive(0,0);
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
        if(turning&&!arrived&&obstruction&&waited>=500) {
          pivotRecovery=forwardRecovery(pose,target,scan,now);
          if(pivotRecovery) continue;
        }
        if(obstruction&&waited>=1000&&displacement-lastTurnAt>=.12) {
          const preferred=error<0?-.18:.18;
          const turn=[preferred,-preferred].find(angle=>canRescanByTurning(map,scan,pose,angle));
          if(turn!==undefined) {
            rescanTurn={heading:wrap(pose.heading+turn),until:now+650};
            lastTurnAt=displacement;
          }
        }
        if(obstruction&&!rescanTurn&&waited>=1800&&canRetreat&&reverseIsMapped(map,pose)&&
          !scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1)) {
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
      } else {
        // Keep the successful boost briefly to get both wheels across the edge.
        if(progressed&&recoveryDuty>(assist?.duty??driveSpeeds.slow.maxDuty)) {
          assist={duty:recoveryDuty,until:now+1200,distance:displacement+.12};
        }
        // Equal profile commands engage the bridge's calibrated wheel-speed balance.
        drive(duty,duty);
      }
      await delay(50,undefined,{signal});
    }
    return displacement;
  } finally {
    drive(0,0);
  }
}
