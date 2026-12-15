import {test} from 'node:test';
import assert from 'node:assert/strict';
import {liveMap} from '../software/server/live-map.ts';
import type {Revision} from '../software/server/schema.ts';
import type {ScanSample} from '../software/server/hardware.ts';
import {route} from '../software/server/planning.ts';
import {Store} from '../software/server/store.ts';
import {Robot} from '../software/server/robot.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('live rays add obstacles, clear changed doors with distinct scans, and preserve the learned map',()=>{
  const base={grid:{width:60,height:60,resolution:.1,origin:{x:-3,y:-3},cells:Array(3600).fill(0)},annotations:[]} as unknown as Revision;
  const id=30*60+40;
  const live=liveMap(base);
  const scan=(range:number,time:number)=>({ranges:Array.from({length:360},(_,i)=>i===180?range:null),yaw:0,observedAt:time}) as ScanSample;
  const pose={x:.01,y:.01,heading:0};
  live.update(scan(1,1),pose);
  assert.equal(live.map.grid.cells[id],100);
  assert.equal(base.grid.cells[id],0);
  for(let time=2;time<=5;time++) live.update(scan(2,time),pose);
  assert.equal(live.map.grid.cells[id],0);
  base.grid.cells[id]=100;
  const door=liveMap(base);
  door.update(scan(2,10),pose);
  door.update(scan(2,10),pose);
  assert.equal(door.map.grid.cells[id],100);
  door.update(scan(2,11),pose);
  assert.equal(door.map.grid.cells[id],0);
  assert.equal(base.grid.cells[id],100);
});

test('returns do not clear occluded cells or change keep-out annotations',()=>{
  const base={grid:{width:60,height:60,resolution:.1,origin:{x:-3,y:-3},cells:Array(3600).fill(100)},annotations:[{kind:'keep-out',name:'test',vertices:[]}]} as unknown as Revision;
  const live=liveMap(base);
  for(let observedAt=1;observedAt<=4;observedAt++) {
    live.update({ranges:Array.from({length:360},(_,i)=>i===180?1:null),yaw:0,observedAt} as ScanSample,{x:.01,y:.01,heading:0});
  }
  assert.equal(live.map.grid.cells[30*60+45],100);
  assert.deepEqual(live.map.annotations,base.annotations);
});

test('planner detours around a live obstacle and reuses a reopened passage',()=>{
  const base={grid:{width:60,height:60,resolution:.1,origin:{x:-3,y:-3},cells:Array(3600).fill(0)},annotations:[]} as unknown as Revision;
  const live=liveMap(base),pose={x:.01,y:.01,heading:0};
  const goal=(p:{x:number;y:number})=>p.x>1.8&&Math.abs(p.y)<.1;
  const initial=route(live.map,pose,goal)!;
  live.update({ranges:Array.from({length:360},(_,i)=>i===180?1:null),yaw:0,observedAt:1} as ScanSample,pose);
  const detour=route(live.map,pose,goal)!;
  assert.ok(detour.length>initial.length);
  for(let observedAt=2;observedAt<=5;observedAt++) {
    live.update({ranges:Array.from({length:360},(_,i)=>i===180?2.5:null),yaw:0,observedAt} as ScanSample,pose);
  }
  // The farther return lies beyond the goal and does not obstruct it.
  assert.equal(route(live.map,pose,goal)!.length,initial.length);
});

test('hardware preview and initial navigation use confirmed live clearing before planning',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-live-planning-'));
  const store=new Store(directory);
  try {
    store.createFloor('test');
    const saved=store.saveDraft('test',{width:60,height:60,resolution:.1,origin:{x:-3,y:-3},
      cells:Array.from({length:3600},(_,i)=>i%60===40?100:0)});
    store.activate('test',saved.id);
    const robot=new Robot(store,false);
    robot.revision=saved.id;
    robot.pose={x:.01,y:.01,heading:0};
    const target={revision:saved.id,x:1.5,y:.01};
    assert.throws(()=>robot.previewNavigation(target),/Kein erreichbarer/);
    robot.scan={ranges:Array(360).fill(2.5),yaw:0,observedAt:Date.now()};
    assert.throws(()=>robot.previewNavigation(target),/Kein erreichbarer/);
    // Reusing the same scan must not count as a second confirmation.
    assert.throws(()=>robot.previewNavigation(target),/Kein erreichbarer/);
    robot.scan={...robot.scan,observedAt:robot.scan.observedAt+1};
    assert.ok(robot.previewNavigation(target).points.length>1);
    let received:Revision|null=null;
    const trials:boolean[]=[];
    robot.hardwareNavigation=async(map,_path,_signal,_align,_failure,test)=>{
      trials.push(Boolean(test));received=map;return 0;
    };
    robot.command('navigate-point',target);
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(received);
    assert.equal((received as Revision).grid.cells[30*60+40],0);
    assert.equal(store.revision(saved.id).grid.cells[30*60+40],100);
    assert.equal(robot.job?.status,'completed');
    robot.command('navigate-point',target,true);
    await new Promise(resolve=>setImmediate(resolve));
    robot.command('navigate-point',target);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(trials,[false,true,false]);
  } finally {
    store.db.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
