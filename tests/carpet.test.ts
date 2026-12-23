import test from 'node:test';
import assert from 'node:assert/strict';
import {simulate} from '../software/sim/world.ts';
import {carpetPlan} from '../software/server/carpet.ts';
import {segmentFree} from '../software/server/planning.ts';
import {driveSpeeds} from '../software/drive-speed.ts';
import type {Revision} from '../software/server/schema.ts';

for(const seed of [42,1,7,9,66])for(const scenario of ['rugEntry','rugTurn','rugBypass'] as const){
  test(`${scenario}: closed loop with marked carpet, seed ${seed}`,async()=>{
    const r=await simulate(scenario,seed);
    assert.equal(r.error,'');assert.equal(r.incidents.length,0);
    assert.ok(r.stopped&&!r.collision&&r.miss<.1);
    assert.ok(r.frames.every(f=>Math.max(Math.abs(f.left),Math.abs(f.right))<=driveSpeeds.fast.maxDuty));
    if(scenario==='rugEntry')assert.ok(r.onRug&&r.entries[0]<10);
    if(scenario==='rugBypass')assert.ok(!r.onRug&&!r.edgeStops&&r.replans>0);
    if(scenario==='rugTurn'){
      assert.ok(r.turnStalls>0&&r.onRug);
      assert.ok(r.frames.some(f=>f.left*f.right<0&&Math.abs(f.left)===driveSpeeds.fast.maxDuty));
    }
  });
}
for(const scenario of ['rugEntry','rugTurn'] as const)test(`${scenario}: unmarked baseline reproduces stall`,async t=>{
  // Keep the historical failure reproducible even in a curves test run.
  const old=process.env.XPLORER_SIM_CURVES;
  t.after(()=>{if(old===undefined)delete process.env.XPLORER_SIM_CURVES;else process.env.XPLORER_SIM_CURVES=old;});
  process.env.XPLORER_SIM_CURVES='0';
   const r=await simulate(scenario,42,'stop',0,1,false);
  assert.ok(r.stopped&&!r.collision&&r.error&&r.miss>1);
  assert.ok(scenario==='rugEntry'?r.edgeStops>0:r.turnStalls>0);
});
test('active recovery gets past an unmarked carpet stall',async()=>{
  const r=await simulate('rugEntry',42,'retry',0,1,false);
  assert.equal(r.error,'');
  assert.equal(r.incidents.length,1);
  assert.ok(r.stopped&&!r.collision&&r.miss<.1);
});
test('high carpet edge: bounded recovery reaches the goal without another agent request',async()=>{
   const r=await simulate('rugHigh');
   assert.equal(r.error,'');assert.equal(r.incidents.length,1);
   assert.ok(r.edgeStops>0&&!r.collision&&r.stopped&&r.miss<.1&&r.elapsed<200000);
});
test('synthetic carpet on Erdgeschoss_v1: stay clear of stairs and reach dining room',async()=>{
  const r=await simulate('rugHome');
  assert.equal(r.map.floor,'Erdgeschoss_v1');assert.equal(r.error,'');
  assert.ok(r.onRug&&r.miss<.1&&!r.collision&&r.stopped);
});
test('a carpet detour cannot shortcut a keep-out zone',()=>{
  const rect=(x:number,y:number,u:number,v:number)=>[{x,y},{x:u,y},{x:u,y:v},{x,y:v}];
  const map:Revision={id:'sim',floor:'test',grid:{width:90,height:60,resolution:.05,origin:{x:0,y:0},cells:Array(5400).fill(0)},annotations:[
    {kind:'carpet',name:'rug',vertices:rect(1.8,1.05,2.4,1.8)},
    {kind:'keep-out',name:'stairs',vertices:rect(1.5,1.85,2.8,3)}]};
  const start={x:.6,y:1.425,heading:0},goal={...start,x:3.75};
  const path=carpetPlan(map,start,[goal]);assert.ok(path.some(p=>p.y<1));
  assert.deepEqual(path.at(-1),goal);assert.ok(path.every((p,i)=>segmentFree(map,i?path[i-1]:start,p)));
});
