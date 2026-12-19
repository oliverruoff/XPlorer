import test from 'node:test';
import assert from 'node:assert/strict';
import {corridor,replanCorridor} from '../software/server/corridor.ts';
import {localSpace} from '../software/server/steering.ts';
import {segmentFree} from '../software/server/planning.ts';
import {navigationFault,NavigationRefresh} from '../software/server/hardware.ts';
import {liveMap} from '../software/server/live-map.ts';
import type {Revision} from '../software/server/schema.ts';
import {clickTarget,simulate} from '../software/sim/world.ts';

const start={x:.425,y:1.025,heading:0},goal={...start,x:2.575};
function fixture():Revision{
  const width=60,height=40;
  return {floor:'test',id:'1',annotations:[],grid:{origin:{x:0,y:0},width,height,resolution:.05,cells:Array(width*height).fill(0)}};
}

test('straight corridor keeps exact goal and a blocked map is not crossed',()=>{
  const map=fixture();
  assert.deepEqual(corridor(map,start,goal),[goal]);
  for(let j=0;j<40;j++)map.grid.cells[j*60+30]=-1;
  assert.equal(corridor(map,start,goal),undefined);
  assert.equal(corridor(map,start,{...goal,x:-1}),undefined);
  assert.equal(corridor(map,start,{...goal,x:4}),undefined);
});
test('cooperative replan preserves the exact detour and respects cancellation',async()=>{
  const map=fixture(),stop=new AbortController();
  map.grid.cells[20*60+30]=100;
  const expected=corridor(map,start,goal,.32);
  assert.ok(expected&&expected.length>1);
  assert.deepEqual(await replanCorridor(map,start,goal,.32,stop.signal),expected);
  stop.abort();
  await assert.rejects(replanCorridor(map,start,goal,.32,stop.signal),{name:'AbortError'});
});
test('choose a wider passage, never cross the keep-out strip, allow narrow fallback',()=>{
  const map=fixture();
  for(let j=0;j<40;j++)if(j<13||j>=21&&j<24||j>=38)map.grid.cells[60*j+30]=100;
  const path=corridor(map,start,goal)!;
  assert.deepEqual(path.at(-1),goal);
  assert.ok(path.some(p=>p.y>1.4));
  map.annotations.push({kind:'keep-out',name:'Treppe',vertices:[{x:1.45,y:1.2},{x:1.6,y:1.2},{x:1.6,y:2},{x:1.45,y:2}]});
  const narrow=corridor(map,start,goal)!;
  assert.deepEqual(narrow.at(-1),goal);
  assert.ok(narrow.every((p,i)=>segmentFree(map,i?narrow[i-1]:start,p)));
  assert.ok(narrow.some(p=>p.y<.92));
});
test('sub-cell jitter does not grow a learned wall, a nearer obstacle still blocks immediately',()=>{
  const map=fixture();map.grid.cells[60*20+30]=100;
  const local=liveMap(map);
  const scan=(x:number,t:number)=>({ranges:Array.from({length:360},(_,i)=>i===180?x-start.x:null),observedAt:t,yaw:0});
  local.update(scan(1.492,1),start);
  assert.equal(local.map.grid.cells[60*20+29],0);
  local.update(scan(1.459,2),start);
  assert.equal(local.map.grid.cells[60*20+29],100);
  assert.equal(map.grid.cells[60*20+29],0);
});
test('swept footprint rejects a pivot into a wall while allowing a stop',()=>{
  const map=fixture();map.grid.cells[16*60+8]=100;
  const local=localSpace(map,start);
  assert.equal(local.clear(0,0),true);
  assert.equal(local.clear(-132,132),false);
  assert.equal(local.clear(132,-132),true);
});
test('motor refresh rejects stale, future, uncalibrated or misaligned samples',()=>{
  const wheels={left:0,right:0,observedAt:1000,pose:{x:0,y:0,yaw:0,segment:'s',track:.187,calibrated:true}};
  const scan={yaw:0,ranges:Array(360).fill(2),observedAt:1000};
  assert.equal(navigationFault(wheels,scan,1250),null);
  assert.match(navigationFault(wheels,scan,1251)!,/odometry/);
  assert.match(navigationFault({...wheels,observedAt:1300},scan,1301)!,/LiDAR/);
  assert.match(navigationFault(wheels,scan,999)!,/odometry/);
  assert.match(navigationFault({...wheels,pose:{...wheels.pose,calibrated:false}},scan,1000)!,/calibrated/);
  assert.match(navigationFault(wheels,{...scan,yaw:null},1000)!,/LiDAR/);
});
test('319 ms wheel dropout stays stopped until two stationary reports and a new scan',()=>{
  const gate=new NavigationRefresh();
  const wheel=(observedAt:number,left=0,segment='s')=>({observedAt,left,right:0,motorDuty:[0,0] as [number,number],
    pose:{x:0,y:0,yaw:0,segment,track:.187,calibrated:true}});
  const scan=(observedAt:number)=>({observedAt,yaw:0,ranges:Array(360).fill(2)});
  assert.equal(gate.ready(wheel(900),scan(900),800,900),false);
  assert.equal(gate.ready(wheel(1000),scan(1000),800,1000),true);
  gate.check(wheel(1000),scan(1100),1319);
  gate.check(wheel(1340),scan(1340),1350);
  assert.ok(gate.pending);
  assert.equal(gate.ready(wheel(1400),scan(1400),1350,1400),false);
  assert.equal(gate.ready(wheel(1500,1),scan(1500),1350,1500),false);
  assert.equal(gate.ready(wheel(1600,1),scan(1500),1350,1600),false);
  assert.equal(gate.ready(wheel(1600,1),scan(1610),1350,1610),true);
  assert.throws(()=>gate.check(wheel(1700,1,'reset'),scan(1700),1700),/Odometrie-Segment gewechselt/);
  for(const t of [2000,3000]){
    if(t===2000)gate.check(null,null,t);
    else gate.check(wheel(t),scan(t),t,false);
    assert.ok(gate.pending);
    gate.ready(wheel(t+100),scan(t+100),t,t+100);
    assert.ok(gate.ready(wheel(t+200),scan(t+200),t,t+200));
  }
  assert.throws(()=>gate.check(wheel(3681),scan(4000),4000),/wiederholte/);
});
test('100 ms feedback: Bürotür and terminal pivot with motor lag',async()=>{
  const r=await simulate('home',42,'retry',0,1,true,'bridge');
  assert.equal(r.error,'');assert.ok(r.stopped&&!r.collision&&r.minGap>0&&r.miss<.1);
  const yaw=r.frames.at(-1)!.pose.heading-r.goal.heading;
  assert.ok(Math.abs(Math.atan2(Math.sin(yaw),Math.cos(yaw)))<Math.PI/15);
  assert.ok(r.elapsed<35000);
});
test('Wohnzimmer to Küche: keep rolling through confirmed localization updates',async t=>{
  for(const key of ['FLOW','CURVES','RAMP','ROLLING']){
    const name='XPLORER_SIM_'+key,old=process.env[name];
    t.after(()=>{if(old===undefined)delete process.env[name];else process.env[name]=old;});
    process.env[name]='1';
  }
  const r=await simulate('home',42,'retry',2,5,true,'bridge');
  assert.equal(r.error,'');
  assert.ok(r.stopped&&!r.collision&&r.minGap>0&&r.miss<.1);
  const stops=r.frames.filter((f,i,a)=>i>0&&!f.left&&!f.right&&(a[i-1].left||a[i-1].right));
  assert.ok(stops.length<=4); // three intermediate stops plus arrival
  const straight=await simulate('free',42,'retry',0,1,true,'bridge');
  assert.ok(!straight.error&&straight.stopped&&!straight.collision);
  assert.equal(straight.frames.filter((f,i,a)=>i>0&&!f.left&&!f.right&&(a[i-1].left||a[i-1].right)).length,1);
});
test('click target without prescribed final yaw remains reachable near a wall',async()=>{
  const r=await simulate('home',42,'retry',3,7,true,'bridge',clickTarget(3,7,42));
  assert.equal(r.error,'');assert.ok(r.stopped&&!r.collision&&r.miss<.1);
});
