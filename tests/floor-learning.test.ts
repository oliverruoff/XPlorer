import test from 'node:test';
import assert from 'node:assert/strict';
import {learnedCarpets,avoidPatches,patches,floorTrip,forget,classifyFloor} from '../software/server/floor-learning.ts';
import type {Revision} from '../software/server/schema.ts';
import {simulate} from '../software/sim/world.ts';
import {segmentFree} from '../software/server/planning.ts';
const map:Revision={id:'a',floor:'test',annotations:[],grid:{width:80,height:60,resolution:.05,origin:{x:0,y:0},cells:Array(4800).fill(0)}};
const start={x:1,y:1.5,heading:0},encoder={...start,x:1.82},fix={...start,x:1.76};
function memory(){const data=new Map();return {setting:<T>(key:string,fallback:T):T=>data.get(key)??fallback,set:(key:string,value:unknown)=>{data.set(key,value);}};}
test('requires independent trips and wheel overtravel; avoids only on later routes',async()=>{
  const db=memory(),first=floorTrip(db,map,.4),rug=Promise.resolve('rug' as const);
  const path=[{...start,x:3.5}],origin={...start,x:.4};
  await first(start,encoder,fix,rug);await first(start,encoder,fix,rug);
  assert.equal(patches(db,'a')[0].votes,1);
  assert.equal(avoidPatches(map,origin,path,patches(db,'a')),path);
  await floorTrip(db,map,.4)(start,encoder,encoder,rug);
  const detour=avoidPatches(map,origin,path,patches(db,'a'));
  assert.notEqual(detour,path);assert.deepEqual(detour.at(-1),path[0]);
  assert.ok(detour.every((p,i)=>segmentFree(map,i?detour[i-1]:origin,p)));
  assert.deepEqual(map.annotations,[]);assert.deepEqual(patches(db,'b'),[]);
  await floorTrip(db,map,.4)(start,encoder,fix,Promise.resolve('hard'));
  assert.deepEqual(patches(db,'a'),[]);
});
test('no guess on turns, poor location, unknown surface, invalid calibration or no grip evidence',async()=>{
  const db=memory(),rug=Promise.resolve('rug' as const);
  for(const p of [{...fix,y:2},{...fix,x:1.55},{...fix,heading:1}])await floorTrip(db,map,.4)(start,encoder,p,rug);
  await floorTrip(db,map,NaN)(start,encoder,fix,rug);
  await floorTrip(db,map,.4)(start,encoder,fix,Promise.resolve('unknown'));
  assert.deepEqual(patches(db,'a'),[]);
  for(let i=0;i<2;i++)await floorTrip(db,map,.4)(start,encoder,encoder,rug);
  assert.equal(patches(db,'a')[0].slip,false);
  const path=[{...start,x:3.5}];assert.equal(avoidPatches(map,start,path,patches(db,'a')),path);
  forget(db,'a');assert.deepEqual(patches(db,'a'),[]);
});
test('real navigation pairs a stopped image with the next fix and tolerates a camera outage',async()=>{
  const pairs:number[]=[];
  const run=await simulate('free',42,'retry',0,1,true,'bridge',undefined,async()=>({observe:async(a,b)=>{pairs.push(b.x-a.x);}}));
  assert.equal(run.error,'');assert.ok(pairs.length&&pairs.every(d=>d>.7));
  let attempts=0;
  const outage=await simulate('free',42,'retry',0,1,true,'bridge',undefined,async()=>{attempts++;throw new Error('offline');});
  assert.ok(attempts>0);assert.equal(outage.error,'');assert.ok(outage.stopped&&!outage.collision);
});
test('overlapping patches merge without spanning gaps',()=>{
  const areas=learnedCarpets([0,.2,1].map(x=>({x,y:1,slip:true,votes:2,time:0,trip:'a'})));
  assert.equal(areas.length,2);
  assert.equal(Math.max(...areas[0].vertices.map(v=>v.x)),.32);
});
test('invalid image fails closed',async()=>{
  assert.equal(await classifyFloor(Buffer.from('fixture'),new AbortController().signal),'unknown');
});
test('a hanging camera does not block navigation',async()=>{
  const run=await simulate('free',42,'retry',0,1,true,'bridge',undefined,()=>new Promise(()=>{}));
  assert.equal(run.error,'');assert.ok(run.stopped&&!run.collision);
});
test('four consistent textures can confirm without slip',async()=>{
  const db=memory(),path=[{...start,x:3.5}];
  for(const texture of [.2,.45,.46,.44,.47]){
    assert.equal(avoidPatches(map,start,path,patches(db,'a')),path);
    await floorTrip(db,map,.4)(start,encoder,encoder,Promise.resolve({surface:'rug',texture}));
  }
  assert.notEqual(avoidPatches(map,start,path,patches(db,'a')),path);
});
