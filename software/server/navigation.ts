import {setTimeout as delay} from 'node:timers/promises';
import type {ScanSample,WheelSample} from './hardware.ts';
import type {Pose,Revision} from './schema.ts';
import {route} from './planning.ts';
import {driveSpeeds} from '../drive-speed.ts';
import {scanMatcher} from './scan-map.ts';
import {clearance,inChassis,lidarBehindAxle} from './chassis.ts';
import {liveMap} from './live-map.ts';

const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const distance=(a:Pose,b:Pose)=>Math.hypot(a.x-b.x,a.y-b.y);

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

export async function driveRoute(map:Revision,start:Pose,path:Pose[],signal:AbortSignal,io:{
  read:()=>Promise<{wheels:WheelSample;scan:ScanSample}>;
  drive:(left:number,right:number)=>void;
  pose:(pose:Pose)=>void;
  route?:(points:Pose[])=>void;
  waitForResume?:()=>Promise<number>;
},alignAtGoal=true) {
  const match=scanMatcher(map.grid);
  const live=liveMap(map);
  map=live.map;
  const goal=path.at(-1);
  const segmentFree=(from:Pose,to:Pose)=>{
    const steps=Math.max(1,Math.ceil(distance(from,to)/(map.grid.resolution/2)));
    for(let i=0;i<=steps;i++) {
      if(!route(map,{x:from.x+(to.x-from.x)*i/steps,y:from.y+(to.y-from.y)*i/steps,heading:from.heading},()=>true)) return false;
    }
    return true;
  };
  const {wheels}=await io.read();
  let origin=wheels.pose!,anchor=start;
  const segment=origin.segment;
  // Keep corners, but avoid stopping at each occupancy-grid cell.
  let targets=path.filter((point,index)=>{
    const next=path[index+1],previous=path[index-1]??start;
    if(!next) return true;
    const a=Math.atan2(point.y-previous.y,point.x-previous.x);
    const b=Math.atan2(next.y-point.y,next.x-point.x);
    return Math.abs(wrap(a-b))>.05;
  });
  let pose=start,displacement=0,lastFix=0,lastProgress=performance.now(),progressPose=start;
  let deadline=lastProgress+240_000;
  const positionTolerance=Math.min(.05,map.grid.resolution);
  let blockedSince:number|null=null;
  let clearScans=0,lastRecoveryScan=0,lastTurnAt=-Infinity;
  let rescanTurn:{heading:number;until:number}|null=null;
  let motion:'turn'|'forward'|null=null;
  let assist:{duty:number;until:number;distance:number}|null=null;
  let backedUp=false;
  let reversing:{from:Pose;until:number}|null=null;
  let retry:{until:number;distance:number}|null=null;
  let replanSince:number|null=null;
  try {
    for(let index=0;index<targets.length;) {
      signal.throwIfAborted();
      const paused=await io.waitForResume?.();
      if(paused) {
        deadline+=paused;
        lastProgress=performance.now();
        progressPose=pose;
        blockedSince=null;
        rescanTurn=null;
        motion=null;
        if(reversing) reversing.until+=paused;
        if(retry) retry.until+=paused;
      }
      const {scan,wheels}=await io.read();
      const odometry=wheels.pose!;
      if(odometry.segment!==segment) throw new Error('Wheel odometry reset');
      const rotation=wrap(anchor.heading-origin.yaw);
      const cosine=Math.cos(rotation),sine=Math.sin(rotation);
      const dx=odometry.x-origin.x,dy=odometry.y-origin.y;
      const headingNow=wrap(odometry.yaw+rotation);
      const next={
        x:anchor.x+dx*cosine-dy*sine+lidarBehindAxle*(Math.cos(anchor.heading)-Math.cos(headingNow)),
        y:anchor.y+dx*sine+dy*cosine+lidarBehindAxle*(Math.sin(anchor.heading)-Math.sin(headingNow)),
        heading:headingNow
      };
      live.update(scan,next);
      displacement+=distance(pose,next);
      pose=next;
      io.pose(pose);
      if(!route(map,pose,()=>true)||!segmentFree(pose,targets[index])) {
        io.drive(0,0);
        motion=null;
        assist=null;
        rescanTurn=null;
        reversing=null;
        const planned=goal&&route(map,pose,p=>Math.hypot(p.x-goal.x,p.y-goal.y)<=map.grid.resolution*Math.SQRT1_2);
        if(planned&&segmentFree(planned.at(-1)??pose,goal!)) {
          targets=[...planned,goal!];
          index=0;
          replanSince=null;
          blockedSince=null;
          io.route?.([pose,...targets]);
        } else {
          replanSince??=performance.now();
          if(performance.now()-replanSince>=15_000) throw new Error('Live-Karte: kein sicherer Weg zum Ziel; Hindernis bleibt bestehen');
          await delay(50,undefined,{signal});
          continue;
        }
      } else replanSince=null;
      if(reversing) {
        const now=performance.now();
        const {from}=reversing;
        const offset=(from.x-pose.x)*Math.cos(from.heading)+(from.y-pose.y)*Math.sin(from.heading);
        const sideways=Math.abs((pose.x-from.x)*Math.sin(from.heading)-(pose.y-from.y)*Math.cos(from.heading));
        if(sideways>.035||Math.abs(wrap(pose.heading-from.heading))>.12) {
          throw new Error('Rücksetzen abgebrochen: Roboter weicht von der geraden Linie ab');
        }
        if(offset>=reverseDistance) {
          io.drive(0,0);
          await delay(250,undefined,{signal});
          reversing=null;
          retry={until:performance.now()+3500,distance:displacement+offset+.12};
          motion=null;
          continue;
        }
        if(now>=reversing.until) throw new Error('Rücksetzen abgebrochen: Rückwärts kein ausreichender Fortschritt');
        const behind=scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1);
        if(behind) throw new Error(`Rücksetzen abgebrochen: ${behind}`);
        const duty=-driveSpeeds.slow.maxDuty;
        io.drive(duty,duty);
        await delay(50,undefined,{signal});
        continue;
      }
      if(displacement-lastFix>=.8) {
        io.drive(0,0);
        await delay(500,undefined,{signal});
        const first=await io.read();
        const candidate=match(first.scan)?.pose;
        await delay(250,undefined,{signal});
        const second=await io.read();
        const confirmed=match(second.scan)?.pose;
        if(!candidate||!confirmed||first.scan.observedAt===second.scan.observedAt||second.wheels.pose!.segment!==segment||
          distance(candidate,confirmed)>.15||Math.abs(wrap(candidate.heading-confirmed.heading))>.15||
          distance(confirmed,pose)>.25||Math.abs(wrap(confirmed.heading-pose.heading))>.25) {
          throw new Error('LiDAR could not confirm the wheel-estimated position');
        }
        anchor=pose=confirmed;
        origin=second.wheels.pose!;
        lastFix=displacement;
        lastProgress=performance.now();
        progressPose=pose;
        motion=null;
        assist=null;
        io.pose(pose);
        continue;
      }
      const target=targets[index],remaining=distance(target,pose);
      const arrived=remaining<=positionTolerance;
      const heading=arrived?target.heading:Math.atan2(target.y-pose.y,target.x-pose.x);
      const error=wrap(heading-pose.heading);
      const final=index===targets.length-1;
      if(arrived&&(!final||!alignAtGoal||Math.abs(error)<=.12)) {
        io.drive(0,0);
        assist=null;
        motion=null;
        index++;
        continue;
      }
      const now=performance.now();
      if(now>deadline) throw new Error('Maximum navigation time exceeded');
      const turning:boolean=arrived||Math.abs(error)>(motion==='turn'?.12:.22);
      if(rescanTurn) {
        const remainingTurn=wrap(rescanTurn.heading-pose.heading);
        if(Math.abs(remainingTurn)>.045&&now<rescanTurn.until&&canRescanByTurning(map,scan,pose,remainingTurn)) {
          const pivot=Math.sign(remainingTurn)*driveSpeeds.fast.pivotDuty;
          io.drive(-pivot,pivot);
        } else {
          io.drive(0,0);
          rescanTurn=null;
          lastRecoveryScan=scan.observedAt;
        }
        await delay(50,undefined,{signal});
        continue;
      }
      if(turning||motion!=='forward'||(assist&&(now>=assist.until||displacement>=assist.distance))) assist=null;
      const stalledFor=motion==='forward'&&!turning?now-lastProgress:0;
      const recoveryDuty=stalledFor>=1350?driveSpeeds.fast.maxDuty:
        stalledFor>=650?driveSpeeds.normal.maxDuty:driveSpeeds.slow.maxDuty;
      if(retry&&(now>=retry.until||displacement>=retry.distance)) retry=null;
      const duty=retry&&!turning?driveSpeeds.fast.maxDuty:Math.max(recoveryDuty,assist?.duty??0);
      const obstruction=scanObstruction(scan,turning?error:null,duty);
      if(obstruction||blockedSince!==null) {
        io.drive(0,0);
        motion=null;
        assist=null;
        if(blockedSince===null) {
          blockedSince=now;
          clearScans=0;
        }
        if(scan.observedAt!==lastRecoveryScan) {
          lastRecoveryScan=scan.observedAt;
          clearScans=obstruction?0:clearScans+1;
        }
        const waited=now-blockedSince;
        if(obstruction&&waited>=1000&&displacement-lastTurnAt>=.12) {
          const preferred=error<0?-.18:.18;
          const turn=[preferred,-preferred].find(angle=>canRescanByTurning(map,scan,pose,angle));
          if(turn!==undefined) {
            rescanTurn={heading:wrap(pose.heading+turn),until:now+650};
            lastTurnAt=displacement;
          }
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
      if(turning&&now-lastProgress>2500) throw new Error('Räder melden beim Drehen keine Bewegung');
      if(!turning&&!progressed&&stalledFor>=2550) {
        io.drive(0,0);
        if(backedUp) throw new Error('Auch nach Rücksetzen und erneutem Anlauf kein Fortschritt');
        if(!reverseIsMapped(map,pose)||scanObstruction(scan,null,driveSpeeds.slow.maxDuty,-1)) {
          throw new Error('Kein Fortschritt bei maximaler Leistung; Rückweg nicht sicher frei');
        }
        backedUp=true;
        reversing={from:pose,until:now+3000};
        assist=null;
        motion=null;
        await delay(250,undefined,{signal});
        continue;
      }
      if(turning) {
        // Live mapping uses this pivot duty to overcome breakaway on the loaded chassis.
        const pivot=Math.sign(error)*driveSpeeds.fast.pivotDuty;
        io.drive(-pivot,pivot);
      } else {
        // Keep the successful boost briefly to get both wheels across the edge.
        if(progressed&&recoveryDuty>(assist?.duty??driveSpeeds.slow.maxDuty)) {
          assist={duty:recoveryDuty,until:now+1200,distance:displacement+.12};
        }
        // Equal profile commands engage the bridge's calibrated wheel-speed balance.
        io.drive(duty,duty);
      }
      await delay(50,undefined,{signal});
    }
    return displacement;
  } finally {
    io.drive(0,0);
  }
}
