import {dockApproachDistance} from '../docking.ts';
import type {ScanSample} from './hardware.ts';
import {navigationRadius} from './chassis.ts';
import {dockSegmentFree,inside,navigationGrid,segmentFree} from './planning.ts';
import type {Pose,Revision} from './schema.ts';

type Point={x:number;y:number};
type Line={distance:number;angle:number};
export type DockReference={
  floor:string;tip:Pose;yaw:number;front:Line;side:Line;sign:1|-1;
  entryDistance:number;
  grid:{width:number;height:number;resolution:number;origin:Point};
  edgeCells:number[];
};
export type DockLeg={reference:DockReference;reverse:boolean;distance?:number;contactSeen?:()=>boolean};
const wrap=(a:number)=>Math.atan2(Math.sin(a),Math.cos(a));
const median=(values:number[])=>values.sort((a,b)=>a-b)[values.length>>1];

export function relativeToDock(tip:Pose,pose:Pose):Pose{
  const c=Math.cos(tip.heading),s=Math.sin(tip.heading),dx=pose.x-tip.x,dy=pose.y-tip.y;
  return {x:c*dx+s*dy,y:c*dy-s*dx,heading:wrap(pose.heading-tip.heading)};
}

export function dockPose(tip:Pose,x:number,y=0,heading=0):Pose{
  const c=Math.cos(tip.heading),s=Math.sin(tip.heading);
  return {x:tip.x+c*x-s*y,y:tip.y+s*x+c*y,heading:wrap(tip.heading+heading)};
}

export function medianScan(scans:ScanSample[]):ScanSample {
  const last=scans.at(-1)!;
  if(!last||last.yaw===null||scans.some((scan,i)=>scan.yaw!==last.yaw||
    i>0&&scan.observedAt<=scans[i-1].observedAt))throw Error('Keine unabhängigen LiDAR-Messungen.');
  return {...last,ranges:last.ranges.map((_,i)=>{
    const values=scans.flatMap(scan=>scan.ranges[i]??[]);
    return values.length>scans.length/2?median(values):null;
  })};
}

export function consensusPose(poses:Pose[]):Pose {
  if(poses.length<5)throw Error('Zu wenige eindeutige Positionen auf der aktiven Karte.');
  const h=poses[0].heading;
  const pose={x:median(poses.map(p=>p.x)),y:median(poses.map(p=>p.y)),
    heading:wrap(h+median(poses.map(p=>wrap(p.heading-h))))};
  if(poses.some(p=>Math.hypot(pose.x-p.x,pose.y-p.y)>.035||Math.abs(wrap(pose.heading-p.heading))>.085))
    throw Error('Position oder Ausrichtung der Ladestation schwankt. Bitte erneut einlernen.');
  return pose;
}

export function dockPoints(scan:ScanSample){
  if(scan.yaw===null)throw Error('LiDAR-Ausrichtung fehlt.');
  const points:Point[]=[];
  for(const [i,d] of scan.ranges.entries()){
    if(d===null)continue;
    const a=scan.yaw+(i-180)*Math.PI/180;
    points.push({x:d*Math.cos(a),y:d*Math.sin(a)});
  }
  return points;
}

// Fit a plane in the scan slice, using the central rays as the seed. Fit
// distance as a function of distance along the wall. A corner, gap or single
// short return cannot define a wall. Raw obstacle checks still see every hit.
function wall(points:Point[],side:0|1|-1,expected?:Line):Line|null {
  // Use the same part of each wall as at contact. From the entrance the
  // entire side wall may be *ahead* of the sensor, not beside it.
  let slope=expected?Math.tan(side*Math.PI/2-expected.angle):0;
  const band=points.filter(({x,y})=>side?x>-.425&&x<.115:Math.abs(y)<.125)
    .map(({x,y})=>side?{u:-side*x,v:side*y}:{u:y,v:x})
    .filter(({v})=>v>0&&v<.7)
    // At the entrance a perpendicular jamb may fill most of the scan.
    // Count support for the taught face only in its association window.
    // Raw scan safety checks remain independent of this fit.
    .filter(({u,v})=>!expected||Math.abs(v-slope*u-expected.distance*Math.hypot(1,slope))<.09);
  const middle=expected?band:band.filter(({u})=>Math.abs(u)<.055);
  if(middle.length<5)return null;
  let intercept=median(middle.map(p=>p.v-slope*p.u));
  for(const tolerance of [.04,.022,.015]){
    const fit=band.filter(({u,v})=>Math.abs(v-intercept-slope*u)<tolerance);
    if(fit.length<10||fit.length<band.length*.62)return null;
    let u=0,v=0,uu=0,uv=0;
    for(const p of fit){u+=p.u;v+=p.v;uu+=p.u*p.u;uv+=p.u*p.v;}
    const n=fit.length,variance=uu-u*u/n;
    if(variance<n*.03**2)return null;
    slope=(uv-u*v/n)/variance;
    intercept=(v-u*slope)/n;
  }
  if(!Number.isFinite(slope)||Math.abs(slope)>.32)return null;
  return {distance:intercept/Math.hypot(1,slope),angle:side*Math.PI/2-Math.atan(slope)};
}

export function measureDock(reference:DockReference,scan:ScanSample,estimate:Pose={x:0,y:0,heading:0}):Pose|null {
  if(scan.yaw!==reference.yaw)return null;
  const points=dockPoints(scan).map(p=>dockPose(estimate,p.x,p.y));
  const front=wall(points,0,reference.front),side=wall(points,reference.sign,reference.side);
  if(!front||!side)return null;
  const a=reference.front.angle,b=reference.side.angle;
  const h1=wrap(a-front.angle),h2=wrap(b-side.angle);
  if(Math.abs(h1-h2)>.12||Math.abs(h1)>.25||Math.abs(h2)>.25)return null;
  // Two non-parallel surface normals constrain both translations. Use the
  // measured contact pose as the origin, not the centre of an occupancy cell.
  const residual=(taught:Line,observed:Line)=>taught.distance-observed.distance+
    estimate.x*Math.cos(observed.angle)+estimate.y*Math.sin(observed.angle);
  const df=residual(reference.front,front),ds=residual(reference.side,side);
  const det=Math.sin(b-a);
  return {x:(df*Math.sin(b)-ds*Math.sin(a))/det,y:(ds*Math.cos(a)-df*Math.cos(b))/det,heading:wrap(estimate.heading+(h1+h2)/2)};
}

function laneProtected(map:Revision,tip:Pose,length:number){
  // Check even thin keep-outs between raster centres in the dock's frame.
  const r=navigationRadius;
  for(const zone of map.annotations){
    if(zone.kind!=='keep-out')continue;
    if(inside(tip,zone.vertices))return true;
    const corners=zone.vertices.map(p=>relativeToDock(tip,{...p,heading:0}));
    for(let i=0;i<corners.length;i++){
      const a=corners[i],b=corners[(i+1)%corners.length];
      let lo=0,hi=1;
      for(const [x,dx,min,max] of [[a.x,b.x-a.x,-length-r,r],[a.y,b.y-a.y,-r,r]]){
        if(!dx){if(x<min||x>max)hi=-1;continue;}
        const t=(min-x)/dx,u=(max-x)/dx;
        lo=Math.max(lo,Math.min(t,u));hi=Math.min(hi,Math.max(t,u));
      }
      if(lo<=hi)return true;
    }
  }
  return false;
}

// A 5 cm wall cell can overlap the swept rectangle although its measured
// surface is outside. Narrow only those boundary cells that several *different*
// rays traversed at contact. Never clear unknown cells, the centre corridor,
// a keep-out, or any obstruction added since teaching. This private copy is
// exclusively for the slow sensor-guided leg, never for normal route planning.
function measuredEdges(map:Revision,tip:Pose,points:Point[],length:number){
  const {cell,center}=navigationGrid(map),{resolution:r,cells}=map.grid;
  const evidence=new Map<number,number>();
  const reach=r*(Math.abs(Math.cos(tip.heading))+Math.abs(Math.sin(tip.heading)))/2;
  if(r>.051)return [];
  for(const p of points){
    const range=Math.hypot(p.x,p.y);
    let previous=-1;
    for(let d=0;d<Math.min(length+.21,range-.012);d+=r/12){
      const id=cell(dockPose(tip,p.x*d/range,p.y*d/range));
      if(id===previous||id<0||cells[id]!==100)continue;
      previous=id;
      const {x,y}=relativeToDock(tip,{...center(id),heading:0});
      const edge=Math.max(Math.abs(y),x,-length-x);
      if(edge>=navigationRadius-reach-.006&&edge<=navigationRadius+reach)
        evidence.set(id,(evidence.get(id)??0)+1);
    }
  }
  return [...evidence].filter(([,n])=>n>=2).map(([id])=>id);
}

export function checkDockLane(map:Revision,ref:DockReference){
  const g=map.grid,base=ref.grid;
  if(ref.floor!==map.floor||base.width!==g.width||base.height!==g.height||base.resolution!==g.resolution||
    base.origin.x!==g.origin.x||base.origin.y!==g.origin.y)throw Error('Kartenraster hat sich geändert. Ladestation bitte neu einlernen.');
  const cells=g.cells.slice();
  for(const id of ref.edgeCells)if(cells[id]===100)cells[id]=0;
  const local={...map,grid:{...g,cells}};
  if(laneProtected(map,ref.tip,ref.entryDistance)||
    !dockSegmentFree(local,dockPose(ref.tip,-ref.entryDistance),ref.tip))
    throw Error('Die Anfahrt ist gesperrt, unbekannt oder blockiert.');
}

export function learnCorner(map:Revision,tip:Pose,scans:ScanSample[]):DockReference {
  if(scans.length<7||scans.at(-1)!.observedAt-scans[0].observedAt<1000)
    throw Error('Zu wenige unabhängige Messungen am Ladekontakt.');
  const scan=medianScan(scans),points=dockPoints(scan);
  const front=wall(points,0);
  const sides=([1,-1] as const).flatMap(sign=>{
    const side=wall(points,sign);
    return side&&side.distance>=.15&&side.distance<=.55?[{sign,side}]:[];
  }).sort((a,b)=>a.side.distance-b.side.distance);
  if(!front||front.distance<.159||front.distance>.35||Math.abs(front.angle)>.16||!sides.length)
    throw Error('Keine geeignete Ecke erkannt. Vorder- und Seitenwand müssen im LiDAR sichtbar sein.');
  const {sign,side}=sides[0];
  if(Math.abs(side.angle-sign*Math.PI/2-front.angle)>.12)throw Error('Die Wände bilden keine eindeutige Ecke.');
  // Leave room for the regular planner to turn before entering a narrow bay.
  let entryDistance=0;
  for(let i=0;i<=10;i++){
    const distance=dockApproachDistance+i*.05,entry=dockPose(tip,-distance);
    if(segmentFree(map,entry,entry,.12)){entryDistance=distance;break;}
  }
  if(!entryDistance)throw Error('Kein freier Startpunkt zum Ausrichten vor der Ladestation.');
  const {cells,...grid}=map.grid;
  const reference={floor:map.floor,tip,yaw:scan.yaw!,front,side,sign,entryDistance,grid,
    edgeCells:measuredEdges(map,tip,points,entryDistance)};
  if(points.length<120||points.some(({x,y})=>x>=-entryDistance-.14&&x<=.14&&Math.abs(y)<.14))
    throw Error('Der LiDAR erkennt zu wenig Platz für die gerade Anfahrt.');
  const stable=scans.filter(s=>{
    const fix=measureDock(reference,s);
    return fix&&Math.hypot(fix.x,fix.y)<.012&&Math.abs(fix.heading)<.065;
  });
  if(stable.length<scans.length*.8)throw Error('Wandabstände schwanken. Roboter am Ladekontakt stehen lassen.');
  checkDockLane(map,reference);
  return reference;
}
