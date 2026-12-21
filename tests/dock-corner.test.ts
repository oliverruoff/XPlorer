import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkDockLane,consensusPose,dockPose,learnCorner,measureDock,relativeToDock} from '../software/server/dock-reference.ts';
import {checkDockScan,driveDockLeg} from '../software/server/dock-drive.ts';
import {dockSegmentFree,navigationGrid} from '../software/server/planning.ts';
import {Robot} from '../software/server/robot.ts';
import {Store} from '../software/server/store.ts';
import type {Pose,Revision} from '../software/server/schema.ts';
import type {ScanSample,WheelSample} from '../software/server/hardware.ts';

const zero={x:0,y:0,heading:0};
const yaw=-88*Math.PI/180;
// Scan of a bay opening into a larger room. Four brackets obstruct the laser.
function scanAt(p:Pose,observedAt:number,side=1):ScanSample{
  const walls=[[.182,.184],[-.43,.184],[-.43,1.3],[-2,1.3],[-2,-1.7],[-.4,-1.7],[-.4,-.44],[.182,-.44]];
  return {yaw,observedAt,ranges:Array.from({length:360},(_,i)=>{
    if([[16,34],[148,166],[220,234],[309,322]].some(([lo,hi])=>i>=lo&&i<=hi))return null;
    const a=yaw+p.heading+(i-180)*Math.PI/180,dx=Math.cos(a),dy=Math.sin(a);
    let best=Infinity;
    for(let i=0;i<walls.length;i++){
      const [x,y]=walls[i],[x2,y2]=walls[(i+1)%walls.length];
      const sx=x2-x,sy=side*(y2-y),det=dx*sy-dy*sx;
      const t=((x-p.x)*sy-(side*y-p.y)*sx)/det;
      const u=((x-p.x)*dy-(side*y-p.y)*dx)/det;
      if(u>=0&&u<=1&&t>0)best=Math.min(best,t);
    }
    return Number.isFinite(best)?best+.002*Math.sin(i*3+observedAt*.01):null;
  })};
}

function fixture(side=1){
  const map:Revision={id:'bay',floor:'A',annotations:[],grid:{origin:{x:-2,y:-2},width:80,height:80,resolution:.05,cells:Array(6400).fill(0)}};
  const {cell}=navigationGrid(map);
  for(let i=0;i<10;i++)map.grid.cells[cell({x:.075-i*.05,y:side*.125})]=100;
  for(let i=-5;i<=3;i++)map.grid.cells[cell({x:.175,y:side*(i*.05+.025)})]=100;
  const scans=Array.from({length:12},(_,i)=>scanAt(zero,i*120,side));
  const reference=learnCorner(map,zero,scans);
  return {map,reference,scans};
}

for(const side of [1,-1]){
  test(`taught corner ${side} measures displacement and heading relative to the charging contact`,()=>{
    const {map,reference}=fixture(side);
    assert.equal(reference.sign,side);
    assert.ok(reference.entryDistance>=.6);
    assert.ok(reference.edgeCells.length>0);
    const old=map.grid.cells.slice();
    assert.equal(dockSegmentFree(map,dockPose(zero,-.3),zero),false);
    checkDockLane(map,reference);
    assert.deepEqual(map.grid.cells,old);
    for(const x of [0,-.08,-.24,-.41,-.6,-.7]){
      const p={x,y:-.009,heading:.027};
      const fix=measureDock(reference,scanAt(p,500,side),{x:x+.01,y:0,heading:0});
      assert.ok(fix,`missing at ${x}`);
      assert.ok(Math.hypot(p.x-fix.x,p.y-fix.y)<.01,JSON.stringify(fix));
      assert.ok(Math.abs(fix.heading-p.heading)<.025);
    }
    const tip={x:4,y:3,heading:3.13},at=dockPose(tip,-.22,.01,.03);
    const local=relativeToDock(tip,at);
    assert.ok(Math.abs(local.x+.22)<1e-10&&Math.abs(local.y-.01)<1e-10&&Math.abs(local.heading-.03)<1e-10);
  });
}

test('a corner never opens map interiors, new obstacles, unknown cells or thin forbidden areas',()=>{
  const {map,reference,scans}=fixture();
  for(const [id,value] of [[reference.edgeCells[0],-1],[navigationGrid(map).cell({x:-.2,y:.02}),100]]){
    const copy=structuredClone(map);
    copy.grid.cells[id]=value;
    assert.throws(()=>checkDockLane(copy,reference),/gesperrt/);
  }
  const changed=structuredClone(map);changed.grid.origin.x+=.05;
  assert.throws(()=>checkDockLane(changed,reference),/Kartenraster/);
  assert.throws(()=>learnCorner(map,zero,scans.map(s=>({...s,observedAt:100}))),/Messungen/);
  assert.throws(()=>learnCorner(map,zero,scans.map(s=>({...s,ranges:s.ranges.map(()=>2)}))),/Ecke/);
  map.annotations.push({kind:'keep-out',name:'Stairs',vertices:[
    {x:-.22,y:-.2},{x:-.215,y:-.2},{x:-.215,y:.2},{x:-.22,y:.2}
  ]});
  assert.throws(()=>checkDockLane(map,reference),/gesperrt/);
});

test('station consensus handles the angle wrap, rejects ambiguous positions and too few independent fixes',()=>{
  const poses=[3.14,-3.14,3.14,3.13,-3.13].map(heading=>({...zero,heading}));
  assert.equal(consensusPose(poses).heading,3.14);
  assert.throws(()=>consensusPose([...poses,zero]),/schwankt/);
  assert.throws(()=>consensusPose(poses.slice(0,4)),/wenige/);
});

test('the measured charging face is allowed, but a closer live obstacle or a blind sector stops the leg',()=>{
  const {reference,scans}=fixture();
  const leg={reference,reverse:false};
  checkDockScan(leg,zero,scans[0]);
  const blocked=structuredClone(scans[0]);blocked.ranges[268]=.153;
  assert.throws(()=>checkDockScan(leg,zero,blocked),/Hindernis/);
  const blind=structuredClone(scans[0]);blind.ranges.fill(null,235,269);
  assert.throws(()=>checkDockScan(leg,zero,blind),/sichtbar/);
  const rear=structuredClone(scans[0]);rear.ranges[88]=.27;
  assert.throws(()=>checkDockScan({reference,reverse:true,distance:.2},zero,rear),/Hindernis/);
});

async function exercise(distance:number,reverse:boolean,fault='') {
  const {map,reference}=fixture();
  let t=1000,command=[0,0],x=reverse?0:-distance,y=0,heading=0;
  let max=0,commands=0;
  const controller=new AbortController();
  const clock={now:()=>t,advance:async(ms:number)=>{
    const [l,r]=command;
    const d=(l+r)/2*ms/1e6;
    const dh=(r-l)*ms/1e6/.18;
    if(fault!=='stall'){
      x+=d*Math.cos(heading+dh/2);
      y+=d*Math.sin(heading+dh/2);
      heading+=dh;
    }
    t+=ms;
  }};
  let scan=scanAt({x,y,heading},t);
  let wheels:WheelSample={observedAt:t,left:0,right:0,velocityMode:true,curveReady:true,motorDuty:[0,0]};
  const run=driveDockLeg(map,{x,y,heading},{reference,reverse,distance},controller.signal,{
     clock,suppressDockFixes:fault==='no-wall-fix',pose(){},drive(l,r){
      command=[l,r];
      if(l||r){
        commands++;
        assert.ok(l*r>0&&(l>0)!==reverse);
        assert.ok(Math.abs(l-r)<=40);
        max=Math.max(max,Math.abs(l),Math.abs(r));
      }
    },
    async read(){
      if(t%100===0){
        scan=scanAt({x,y,heading},t);
        wheels={...wheels,observedAt:t,pose:{x,y,yaw:heading,track:.18,calibrated:true,segment:'a'}};
        if(commands){
          if(fault==='dropout')scan.observedAt-=500;
          if(fault==='protocol')wheels.velocityMode=false;
          if(fault==='obstacle')scan.ranges[reverse?88:268]=.17;
          if(fault==='cancel')controller.abort();
        }
      }
      return {scan,wheels};
    }
  });
  if(fault&&fault!=='no-wall-fix')await assert.rejects(run,/Hindernis|gestoppt|aborted|Radfortschritt/);
  else {
    const travelled=await run;
    assert.ok(Math.abs(travelled-distance)<.009);
    assert.ok(Math.abs((reverse?-distance:0)-x)<.009);
 }
  assert.ok(commands>0&&max<=90);
  assert.deepEqual(command,[0,0]);
}
test('final approach continues without wall localization when the scan corridor is clear',async()=>{
  const {reference}=fixture();
  await exercise(reference.entryDistance,false,'no-wall-fix');
});
for(const distance of [.08,.17,.3,.65]){
  test(`closed loop with 100 ms sensor updates: leave and return ${distance} m`,async()=>{
    await exercise(distance,true);
    await exercise(distance,false);
  });
}
for(const fault of ['stall','protocol','obstacle','dropout','cancel']){
  test(`corner drive stops both wheels on ${fault}`,async()=>{
    for(const reverse of [true,false])await exercise(.2,reverse,fault);
  });
}

test('active station retains only its own server calibration; edits cannot forge or move it',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'xplorer-corner-'));
  const store=new Store(dir),robot=new Robot(store,false);
  t.after(()=>{robot.stop();store.db.close();rmSync(dir,{recursive:true,force:true});});
  const {map,reference}=fixture();
  store.createFloor(map.floor);
  const dock={kind:'dock' as const,name:'Bay',approach:zero,finalApproach:true as const,corner:reference};
  const base=store.saveDraft(map.floor,map.grid,[dock]);
  store.activate(base.floor,base.id);
  robot.select(base.floor);
  const saved=robot.editMap(base,map.grid,[{...dock,name:'Renamed',corner:{...reference,edgeCells:[0]}}]);
  assert.deepEqual(saved.annotations,[{...dock,name:'Renamed'}]);
  const moved=robot.editMap(saved,map.grid,[{...dock,approach:{...zero,x:.1}}]);
  assert.ok(!('corner' in moved.annotations[0]));
  assert.throws(()=>robot.testDock(moved.id,'Bay',.1),/Ladekontakt/);
});
