import {setTimeout as delay} from 'node:timers/promises';
import {clearance,inChassis,lidarBehindAxle,navigationRadius} from './chassis.ts';
import {checkDockLane,dockPoints,dockPose,measureDock,relativeToDock,type DockLeg} from './dock-reference.ts';
import {navigationFault,type ScanSample,type WheelSample} from './hardware.ts';
import type {Pose,Revision} from './schema.ts';

type DockIO={
  suppressDockFixes?:boolean;
  read:()=>Promise<{wheels:WheelSample;scan:ScanSample;pose?:Pose}>;
  drive:(left:number,right:number)=>void;
  pose:(pose:Pose)=>void;
  waitForResume?:()=>Promise<number>;
  motionNear?:(pose:Pose)=>boolean;
  clock?:{now:()=>number;advance:(ms:number)=>Promise<void>};
};
const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const clamp=(x:number,max:number)=>Math.min(max,Math.max(-max,x));

// The front wall is visible even at contact. Check the entire remaining
// swept lane plus stopping margin, and the actual chassis at every scan.
// Only returns on the taught face may enter the normal forward stop zone.
export function checkDockScan(leg:DockLeg,pose:Pose,scan:ScanSample) {
  const {reference:ref,reverse}=leg;
  if(scan.yaw!==ref.yaw)throw Error('LiDAR-Ausrichtung hat sich geändert.');
  const points=dockPoints(scan),direction=reverse?-1:1;
  const sectors=[0,0,0,0];
  const front=ref.front,cos=Math.cos(front.angle),sin=Math.sin(front.angle);
  for(const p of points){
    const along=p.x*direction;
    const sector=Math.floor(Math.atan2(p.y,along)*6/Math.PI+2);
    if(sector>=0&&sector<4)sectors[sector]++;
    const q=dockPose(pose,p.x,p.y);
    const face=!reverse&&q.x*cos+q.y*sin>=front.distance-.021;
    const near=along>=0&&along<.265&&Math.abs(p.y)<navigationRadius;
    const lane=along>=0&&Math.abs(q.y)<navigationRadius&&
      (reverse?q.x>=-(leg.distance!+navigationRadius):q.x<=navigationRadius+.01);
    if(inChassis(p.x,p.y,clearance)||lane||near&&(!face||p.x<.145))
      throw Error(`LiDAR: Hindernis in der Anfahrt (${Math.round(p.x*100)} cm längs, ${Math.round(p.y*100)} cm seitlich).`);
  }
  if(points.length<120||sectors.some(n=>n<4))
    throw Error('LiDAR: Fahrbereich beim Andocken nicht ausreichend sichtbar.');
}

// Physical wheel commands are signed velocities (~1 mm/s per unit) on
// protocol 3. No pivot, breakaway boost, replanning or blind final push.
export async function driveDockLeg(map:Revision,start:Pose,leg:DockLeg,signal:AbortSignal,io:DockIO) {
  const {reference:ref,reverse}=leg;
  const clock=io.clock??performance;
  const wait=(ms:number)=>io.clock?io.clock.advance(ms):delay(ms,undefined,{signal});
  const direction=reverse?-1:1;
  const target=reverse?-leg.distance!:0;
  let pose=relativeToDock(ref.tip,start);
  let previous:NonNullable<WheelSample['pose']>|undefined;
  let previousEstimate:Pose|undefined;
  let distance=0,limit=0,lastScan=-1,lastWheel=-1;
  let lastProgress=clock.now(),progress=0,deadline=lastProgress+4000;
  let started=false;
  let disagreements=0;
  const fixes:Pose[]=[];
  try {
    io.drive(0,0);
    checkDockLane(map,ref);
    if(reverse&&(!Number.isFinite(target)||target>-.08||target < -ref.entryDistance))
      throw Error('Ungültige Teststrecke.');
    while(clock.now()<deadline){
      signal.throwIfAborted();
      const paused=await io.waitForResume?.();
      if(paused){deadline+=paused;lastProgress+=paused;}
      const {scan,wheels,pose:estimate}=await io.read();
      signal.throwIfAborted();
      const fault=navigationFault(wheels,scan,io.clock?.now());
      if(fault||!wheels.velocityMode||!wheels.curveReady||!wheels.motorDuty||!wheels.pose)
        throw Error('Ladefahrt gestoppt: '+(fault??'Radregelung nicht bereit.'));
      const odom=wheels.pose;
      if(previous&&previous.segment!==odom.segment)throw Error('Radodometrie wurde zurückgesetzt.');
      if(scan.observedAt<lastScan||wheels.observedAt<lastWheel)throw Error('Sensorzeit ist zurückgesprungen.');
      if(previous&&wheels.observedAt!==lastWheel){
        const dx=odom.x-previous.x,dy=odom.y-previous.y,dh=wrap(odom.yaw-previous.yaw);
        const d=Math.hypot(dx,dy),rotation=pose.heading-previous.yaw;
        if(d>.04||Math.abs(dh)>.09||!started&&(d>.001||Math.abs(dh)>.008))
          throw Error('Unerwartete Radbewegung beim Andocken.');
        distance+=d;
        if(estimate&&previousEstimate){
          const dx=estimate.x-previousEstimate.x,dy=estimate.y-previousEstimate.y;
          const rotation=pose.heading-previousEstimate.heading;
          pose={x:pose.x+dx*Math.cos(rotation)-dy*Math.sin(rotation),
            y:pose.y+dx*Math.sin(rotation)+dy*Math.cos(rotation),
            heading:wrap(pose.heading+wrap(estimate.heading-previousEstimate.heading))};
        }else pose={
          x:pose.x+dx*Math.cos(rotation)-dy*Math.sin(rotation)+lidarBehindAxle*(Math.cos(pose.heading)-Math.cos(pose.heading+dh)),
          y:pose.y+dx*Math.sin(rotation)+dy*Math.cos(rotation)+lidarBehindAxle*(Math.sin(pose.heading)-Math.sin(pose.heading+dh)),
          heading:wrap(pose.heading+dh)
        };
      }
      previousEstimate=estimate;
      previous=odom;
      lastWheel=wheels.observedAt;
      if(scan.observedAt!==lastScan){
        lastScan=scan.observedAt;
        const fix=io.suppressDockFixes&&!reverse?null:measureDock(ref,scan,pose);
        const conflict=fix&&(Math.abs(fix.x-pose.x)>(started?.027:.06)||Math.abs(fix.y-pose.y)>(started?.032:.055)||
          Math.abs(wrap(fix.heading-pose.heading))>(started?.10:.16));
        disagreements=conflict?disagreements+1:0;
        if(disagreements>=2||reverse&&(!fix||conflict))
          throw Error('Die eingelernten Wände und die Radposition stimmen nicht überein.');
        const accepted=conflict?null:fix;
        checkDockScan(leg,accepted??pose,scan);
        if(!started){
          if(wheels.motorDuty.some(Boolean))throw Error('Räder vor der Ladefahrt nicht im Stillstand.');
          if(conflict){fixes.length=0;await wait(25);continue;}
          if(accepted){
            fixes.push(accepted);
            if(fixes.length<4){await wait(25);continue;}
            const median=(key:keyof Pose)=>fixes.map(f=>f[key]).sort((a,b)=>a-b)[2];
            pose={x:median('x'),y:median('y'),heading:median('heading')};
            if(fixes.some(f=>Math.abs(f.x-pose.x)>.012||Math.abs(f.y-pose.y)>.025||Math.abs(f.heading-pose.heading)>.06))
              throw Error('Wandposition vor der Ladefahrt nicht stabil.');
          }else if(pose.x>target||pose.x< -ref.entryDistance-.05){
            throw Error('Start des Anfahrpfeils ohne Wandposition nicht sicher erreicht.');
          }
          if(reverse&&(Math.hypot(pose.x,pose.y)>.012||Math.abs(pose.heading)>.06))
            throw Error('Test muss direkt am eingelernten Ladekontakt beginnen.');
          limit=direction*(target-pose.x)+.018;
          deadline=clock.now()+4000+Math.max(0,limit)*30_000;
          lastProgress=clock.now();
          started=true;
        }else if(accepted){
          pose.x+=.32*(accepted.x-pose.x);
          pose.y+=.16*(accepted.y-pose.y);
          pose.heading=wrap(pose.heading+.16*wrap(accepted.heading-pose.heading));
        }
      }
      if(!started){await wait(25);continue;}
      const current=dockPose(ref.tip,pose.x,pose.y,pose.heading);
      io.pose(current);
      if(io.motionNear?.(current))throw Error('Bewegung nahe der Ladestation erkannt.');
      if(Math.abs(pose.heading)>.16||Math.abs(pose.y)>.04||pose.x<-.001-ref.entryDistance-.05||
        pose.x>.012||distance>limit||pose.x>-.065&&(Math.abs(pose.y)>.014||Math.abs(pose.heading)>.09))
        throw Error('Ladefahrt gestoppt: zu weit von der eingelernten Spur entfernt.');
      const remaining=direction*(target-pose.x);
      // Allow for one 100 ms encoder interval and the ROS stop command.
      if(remaining<=(reverse?.007:.004)||!reverse&&remaining<.06&&leg.contactSeen?.())return distance;
      if(distance-progress>.002){progress=distance;lastProgress=clock.now();}
      if(clock.now()-lastProgress>650)throw Error('Kein Radfortschritt beim Andocken.');
      const speed=remaining<.045?30:remaining<.13?45:65;
      const offset=pose.y+lidarBehindAxle*Math.sin(pose.heading);
      const desired=clamp(-direction*6*offset,.115);
      const turn=Math.round(clamp(115*(desired-pose.heading),Math.min(15,speed/4)));
      io.drive(direction*speed-turn,direction*speed+turn);
      await wait(25);
    }
    throw Error('Zeitgrenze für die Ladefahrt erreicht.');
  } finally {io.drive(0,0);}
}
