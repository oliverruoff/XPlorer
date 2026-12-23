import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {changes} from '../software/server/changes.ts';
import {createApp} from '../software/server/app.ts';
import {driveRoute,quickBypass} from '../software/server/navigation.ts';
import {liveMap} from '../software/server/live-map.ts';
import {segmentFree} from '../software/server/planning.ts';
import type {ScanSample} from '../software/server/hardware.ts';
import type {Revision} from '../software/server/schema.ts';

const grid={width:40,height:40,resolution:.1,origin:{x:-2,y:-2},cells:Array(1600).fill(0)};
grid.cells[830]=100;
const base:Revision={floor:'Lab',id:'test',grid,annotations:[]};
test('motion follows displaced returns, expires, and never clears occluded walls',()=>{
  const c=changes(base);
  c.observe(new Set([825]),new Set(),1000,true);
  assert.deepEqual(c.overlay(1000).recent,[825]);
  c.observe(new Set([823]),new Set(),1100,true);
  assert.deepEqual(c.overlay(1100).moving,[823]);
  assert.ok(c.movingNearby(0,0));
  assert.ok(!c.movingNearby(-.1,0));
  assert.ok(c.movingNearby(-.1,0,.5));
  assert.ok(!c.movingNearby(-1,-1));
  assert.deepEqual(c.overlay(3000).moving,[]);
  for(let n=0;n<=60;n++)c.observe(new Set([823]),new Set(),4000+n*1000,true);
  assert.deepEqual(c.overlay(64000).stable,[823]);
  assert.deepEqual(c.overlay(64000).cleared,[]);
  for(let n=0;n<=60;n++)c.observe(new Set(),new Set([823,830]),65000+n*1000,true);
  assert.deepEqual(c.overlay(125000).cleared,[830]);
  assert.deepEqual(c.overlay(125000).stable,[]);
  c.observe(new Set([830]),new Set([830]),126000,true);
  assert.deepEqual(c.overlay(126000).cleared,[]);
});
test('temporary standoff triggers a detour and does not erase real obstacles',()=>{
  let ids=[830];
  const live=liveMap(base,undefined,()=>({ids,distance:.4}));
  const pose={x:0,y:0,heading:0};
  const scan=(observedAt:number)=>({ranges:Array(360).fill(null),yaw:0,observedAt}) as ScanSample;
  live.update(scan(1),pose);
  assert.equal(live.map.grid.cells[832],100);
  assert.equal(live.map.grid.cells[833],0);
  ids=[];live.update(scan(2),pose);
  assert.equal(live.map.grid.cells[832],0);
  assert.equal(live.map.grid.cells[830],100);
  assert.equal(base.grid.cells[832],0);
});
test('quick bypass validates both legs and refuses a blocked approach',()=>{
  const start={x:-.5,y:.05,heading:0},target={...start,x:1.65};
  const clock={now:()=>0};
  const via=quickBypass(base,start,target,clock);
  assert.ok(via&&segmentFree(base,start,via)&&segmentFree(base,via,target));
  assert.equal(quickBypass(base,{...start,x:.55},target,clock),undefined);
  let ms=0;
  assert.equal(quickBypass(base,start,target,{now:()=>ms+=7}),undefined);
});
test('in-motion scans are not eligible for automatic map changes',()=>{
  const c=changes(base);
  for(let n=1;n<80;n++)c.observe(new Set([823]),new Set([830]),1000*n,false);
  assert.deepEqual(c.overlay(79000).stable,[]);
  assert.deepEqual(c.overlay(79000).cleared,[]);
});
test('nearby motion holds motors at zero and eventually aborts',async()=>{
  let now=0;
  const pose={x:0,y:0,heading:0};
  await assert.rejects(driveRoute(base,pose,[{...pose,x:1}],new AbortController().signal,{
    clock:{now:()=>now,advance:async(ms:number)=>{now+=ms;}},motionNear:()=>true,
    read:async()=>({scan:{yaw:0,ranges:Array(360).fill(null),observedAt:now},wheels:{pose:{...pose,yaw:0,segment:1}}}) as never,
    pose:()=>{},drive:(l,r)=>{assert.equal(l,0);assert.equal(r,0);}
  }),/Bewegung im Nahbereich/);
});
test('hardware controller stops for a brief blockage without replacing its straight route',async()=>{
  const start={x:0,y:.05,heading:0};
  const controller=new AbortController();
  let reads=0;
  const commands:number[][]=[];
  await assert.rejects(driveRoute(base,start,[{...start,x:.75}],controller.signal,{
    read:async()=>{
      const observedAt=++reads;
      return {
        scan:{yaw:0,ranges:Array(360).fill(3),observedAt},
        wheels:{left:0,right:0,observedAt,pose:{x:0,y:0,yaw:0,track:.187,calibrated:true,segment:'test'}},
        pose:start
      };
    },
    movingBuffer:()=>({ids:reads===2?[823]:[],distance:.1}),
    route:()=>assert.fail('a single blocked scan must not publish a detour'),
    pose:()=>{},
    drive:(left,right)=>{
      commands.push([left,right]);
      if(left||right)controller.abort();
    }
  },false),{name:'AbortError'});
  assert.deepEqual(commands[0],[0,0]);
  const forward=commands.find(([left,right])=>left||right);
  assert.ok(forward&&forward[0]>0&&forward[0]===forward[1]);
});
test('LiDAR draft, restore as copy, guard selected/last versions and remove old version',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'maps-'));
  const {app,robot}=await createApp({directory,token:'',openDashboard:true,simulated:true,provider:'simulator'});
  t.after(async()=>{await app.close();rmSync(directory,{recursive:true});});
  const store=robot.store,floor='Lab';store.createFloor(floor);
  const original=store.saveDraft(floor,grid);store.activate(floor,original.id);
  const draft=store.lidarDraft(original.id,[823,824,825],[830])!;
  assert.equal(store.lidarDraft(original.id,[827],[]),undefined);
  assert.equal(store.revision(original.id).grid.cells[830],100);
  assert.equal(draft.grid.cells[830],0);assert.equal(draft.grid.cells[823],100);
  assert.throws(()=>store.deleteRevision(floor,original.id));
  const post=(path:string,id:string)=>app.inject({method:'POST',url:'/api/map/'+path,payload:{floor,id}});
  const restored=await post('restore',draft.id);
  assert.equal(restored.statusCode,200,restored.body);
  const copy=restored.json().map;
  assert.notEqual(copy.id,draft.id);assert.deepEqual(copy.grid,draft.grid);
  assert.equal(robot.revision,copy.id);
  assert.equal((await post('delete-version',draft.id)).statusCode,200);
  assert.throws(()=>store.revision(draft.id));
  assert.throws(()=>store.deleteRevision('Other',original.id));
  store.deleteRevision(floor,original.id);
  assert.throws(()=>store.deleteRevision(floor,copy.id));
});
