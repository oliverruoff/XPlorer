import test from 'node:test';
import assert from 'node:assert/strict';
import {rooms,homePlan,simulate,scenarios} from '../software/sim/world.ts';
import {chooseLidarEscape,driveRoute} from '../software/server/navigation.ts';
import {Recovery} from '../software/server/recovery.ts';

test('LiDAR escape chooses a visible opening independently of occupied map cells',()=>{
  const {map}=homePlan(0,1);
  const start={x:0,y:0,heading:0};
  const blockedMap={...map,annotations:[],grid:{...map.grid,cells:map.grid.cells.map(()=>100)}};
  const observedAt=Date.now();
  const ranges=Array.from({length:360},(_,bin)=>Math.abs(bin-220)<=24?2:.8);
  const scan={yaw:0,ranges,observedAt};
  const escape=chooseLidarEscape(blockedMap,start,scan);
  assert.ok(escape);
  assert.ok(Math.abs(escape.turn-40*Math.PI/180)<1e-8);
  assert.equal(escape.travel,.5);
  assert.equal(chooseLidarEscape(blockedMap,start,{...scan,ranges:ranges.map((_,bin)=>bin===220?2:null)}),undefined);
  const keepOut={kind:'keep-out' as const,name:'Treppe',vertices:[
    {x:-.3,y:-.3},{x:.3,y:-.3},{x:.3,y:.3},{x:-.3,y:.3}
  ]};
  assert.equal(chooseLidarEscape({...blockedMap,annotations:[keepOut]},start,scan),undefined);
});

test('a stopped LiDAR escape replans from its confirmed off-track position',async()=>{
  const start={x:0,y:0,heading:0},goal={...start,x:1};
  const offTrack={...start,x:.25,y:.04};
  const map={id:'sim',floor:'lab',annotations:[],grid:{
    width:80,height:80,resolution:.05,origin:{x:-2,y:-2},cells:Array(6400).fill(0)
  }};
  let time=0,pose=start,duty:[number,number]=[0,0],routes=0;
  const replanned=new Error('normal route ready');
  await assert.rejects(driveRoute(map,start,[],new AbortController().signal,{
    lidarEscape:true,failure:{goal,error:new Error('Kein erreichbarer Weg zum Ziel')},
    clock:{now:()=>time,advance:async ms=>{time+=ms;if(duty[0]>0)pose=offTrack;}},
    drive:(left,right)=>{duty=[left,right];},
    pose:()=>{},
    read:async()=>({pose,scan:{yaw:0,ranges:Array(360).fill(2),observedAt:time},wheels:{
      left:0,right:0,observedAt:time,motorDuty:duty,velocityMode:true,
      pose:{x:pose.x,y:pose.y,yaw:pose.heading,track:.18,calibrated:true,segment:'test'}
    }}),
    route:points=>{
      if(++routes!==2)return;
      assert.deepEqual(duty,[0,0]);
      assert.deepEqual(points[0],offTrack);
      assert.deepEqual(points.at(-1),goal);
      throw replanned;
    }
  }),replanned);
});

test('Erdgeschoss_v1: all 56 directed room pairs have a plan',()=>{
  assert.equal(rooms.length,8);
  for(let from=0;from<rooms.length;from++)for(let to=0;to<rooms.length;to++)if(from!==to){
    const {map,targets}=homePlan(from,to);
    assert.ok(map.annotations.some(a=>a.kind==='keep-out'&&a.name==='Treppe'));
    assert.deepEqual(targets.at(-1),rooms[to].arrival);
  }
});
test('Erdgeschoss_v1: Wohnzimmer to Esszimmer closed loop',async()=>{
  const r=await simulate('home',42,'retry',2,4);
  assert.equal(r.map.floor,'Erdgeschoss_v1');assert.equal(r.error,'');
  assert.ok(r.stopped&&!r.collision&&r.minGap>0&&r.miss<.1);
});
for(const scenario of scenarios)test('closed loop: '+scenario,async()=>{
  const r=await simulate(scenario);
  assert.ok(r.stopped&&!r.collision);
  if(['free','detour','door'].includes(scenario)){
    assert.equal(r.error,'');assert.ok(r.miss<.09);
    if(scenario!=='free')assert.ok(r.replans>0);
  }else{
    assert.ok(r.error&&r.miss>.5);
    assert.doesNotMatch(r.error,/timeout|handoff|Missing incident/i);
  }
  assert.equal(r.incidents.length,['free','detour','cancel'].includes(scenario)?0:1);
  if(scenario==='door'){
    assert.match(r.incidents[0].error,/Live-Karte/);
    assert.deepEqual(r.frames.at(-1)?.route.at(-1),r.incidents[0].goal);
  }
  if(scenario==='closed')assert.match(r.error,/kein freier Weg|Position nicht bestätigt/);
  if(scenario==='reset')assert.match(r.error,/odometry reset/);
  if(scenario==='blind')assert.match(r.error,/nicht ausreichend sichtbar/);
  if(scenario==='cancel')assert.match(r.error,/aborted/);
});
for(const seed of [1,7,9,66])test('detour with drift, seed '+seed,async()=>{
  const r=await simulate('detour',seed);
  assert.ok(!r.error&&r.stopped&&r.minGap>0&&r.miss<.09&&!r.incidents.length);
});
for(const side of ['left','right'] as const)test('bounded escape '+side+' and resume',async()=>{
  const r=await simulate('door',42,side);
  assert.ok(!r.error&&r.stopped&&!r.collision&&r.miss<.09);
  assert.ok(r.frames.some(f=>(f.pose.y-1.425)*(side==='left'?1:-1)>.25));
});
test('failed initial plan reports the goal without issuing motion',async()=>{
  const start={x:0,y:0,heading:0},goal={...start,x:1},error=new Error('Kein erreichbarer Weg zum Ziel');
  let notified=false;
  await assert.rejects(driveRoute({id:'sim',floor:'lab',annotations:[],grid:{width:1,height:1,resolution:.05,origin:start,cells:[100]}},start,[],new AbortController().signal,{
    failure:{goal,error},drive:(l,r)=>assert.deepEqual([l,r],[0,0]),pose:()=>{},read:async()=>{throw new Error('unexpected read');},
    help:async incident=>{notified=true;assert.deepEqual(incident.goal,goal);return 'stop';}
  }),error);assert.ok(notified);
});
test('agent veto prevents resumption even if door opens',async()=>{
  const r=await simulate('door',42,'stop');assert.match(r.error,/Live-Karte/);assert.ok(r.miss>3&&r.stopped);
});
test('no agent, disconnect, late decision, abort, single-use token',async()=>{
  const b=new Recovery(),c=new AbortController(),pose={x:1,y:1,heading:0};
  const ask=()=>b.ask({error:'test',pose,goal:pose,revision:'a'},c.signal);
  assert.equal(await ask(),'stop');b.poll();const first=ask(),id=b.poll()!.id;
  b.disconnect();assert.equal(await first,'stop');b.poll();const second=ask();
  assert.equal(b.decide(id,'retry'),false);assert.equal(b.decide(b.poll()!.id,'left'),true);
  assert.equal(await second,'left');assert.equal(b.poll(),null);
  const third=ask();c.abort();assert.equal(await third,'stop');
});
