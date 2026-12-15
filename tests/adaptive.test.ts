import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../software/server/store.ts';
import {simulate,rooms} from '../software/sim/world.ts';
import {bend,doorway,preview,tripMemory,wheelFault} from '../software/server/adaptive.ts';
import {inside} from '../software/server/planning.ts';
import type {Revision} from '../software/server/schema.ts';
const map:Revision={id:'test',floor:'test',annotations:[],grid:{origin:{x:0,y:0},width:80,height:60,resolution:.05,cells:Array(4800).fill(0)}};
const start={x:.8,y:1.52,heading:0},end={...start,x:3.2};
test('curves keep calibrated normal profile inside, fast outside; detect a lagging wheel',()=>{
  assert.deepEqual(bend(.1),[163,133]);assert.deepEqual(bend(-.1),[176,113]);
  assert.ok(wheelFault({left:0,right:0},{left:200,right:5}));
  assert.ok(!wheelFault({left:2147483640,right:0},{left:-2147483456,right:-234}));
});
test('approach a narrow opening straight and brake before a sharp corner',()=>{
  const wall=structuredClone(map);
  for(let y=0;y<60;y++)if(y<25||y>35)wall.grid.cells[80*y+40]=100;
  const legs=doorway(wall,start,end);assert.equal(legs.length,2);assert.equal(legs[0].y,legs[1].y);
  assert.equal(doorway(map,start,end).length,0);
  assert.ok(preview(map,start,{...start,x:1.3},{...start,x:1.3,y:2}).brake);
});
test('learned high delays divert a later route only on that revision',()=>{
  const dir=mkdtempSync(join(tmpdir(),'xp-')),store=new Store(dir);
  try{
    const trip=tripMemory(store,map);trip.sample({...start,x:2},0);trip.sample({...start,x:2},100,true);trip.save();
    assert.ok(tripMemory(store,map).plan(start,[end]).length>1);
    assert.deepEqual(tripMemory(store,{...map,id:'other'}).plan(start,[end]),[end]);
  }finally{store.db.close();rmSync(dir,{recursive:true});}
});
for(const scenario of ['detour','rugEntry','rugTurn','rugBypass','rugHigh'] as const)test('adaptive '+scenario,async()=>{
  const run=await simulate(scenario,42,'retry',0,1,true,'bridge',undefined,undefined,true);
  assert.ok(run.stopped&&!run.collision);assert.equal(!!run.error,scenario==='rugHigh',run.error);
  const arcs=run.frames.filter(f=>f.left>0&&f.right>0&&f.left!==f.right);
  assert.equal(arcs.length>0,scenario==='detour');
});
test('locked inner wheel stops the trip without agent retry',async()=>{
  const run=await simulate('detour',42,'retry',0,1,true,'bridge',undefined,undefined,true,false,true);
  assert.match(run.error,/Radfortschritt/);assert.ok(run.stopped&&!run.collision&&!run.incidents.length);
});
test('flexible room arrival remains inside the requested room',async()=>{
  const run=await simulate('home',42,'retry',0,1,true,'bridge',undefined,undefined,true,true);
  assert.ok(!run.error&&!run.collision&&run.stopped&&run.miss<.25);
  assert.ok(inside(run.frames.at(-1)!.pose,rooms[1].vertices));
});
