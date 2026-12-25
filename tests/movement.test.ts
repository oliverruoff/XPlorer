import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {DockTraceReplay,dockOdometryPose,MovementCapture,MovementReplay} from '../software/server/movement.ts';
import {Robot} from '../software/server/robot.ts';
import {Store} from '../software/server/store.ts';
import type {WheelSample} from '../software/server/hardware.ts';

test('capture keeps timed changes and pauses; replay stops on an obstacle',()=>{
  const capture=new MovementCapture();
  capture.observe(108,108,100);
  capture.observe(108,108,140);
  capture.observe(0,0,200);
  capture.observe(-108,-108,320);
  capture.observe(0,0,440);
  const saved=capture.finish()!;
  assert.deepEqual(saved.steps,[{left:108,right:108,ms:100},{left:0,right:0,ms:120},{left:-108,right:-108,ms:120}]);
  const wheels:WheelSample={left:0,right:0,observedAt:100,motorDuty:[0,0],
    pose:{x:0,y:0,yaw:0,track:.18,calibrated:true,segment:'test'}};
  const imu={ax:0,ay:0,az:9.8,yawRate:0,observedAt:100};
  const scan={yaw:0,ranges:Array<number|null>(360).fill(2),observedAt:100};
  const replay=new MovementReplay(saved.steps,wheels);
  assert.deepEqual(replay.update(wheels,imu,null,100).duty,[108,108]);
  assert.deepEqual(replay.update(wheels,imu,scan,205).duty,[0,0]);
  scan.ranges[0]=.15;
  assert.throws(()=>replay.update(wheels,imu,scan,330),/Hindernis/);
});

test('dock replay follows measured movement with no LiDAR coverage and stops on contact or deviation',()=>{
  const wheels:WheelSample={left:0,right:0,observedAt:100,motorDuty:[0,0],
    pose:{x:0,y:0,yaw:0,track:.18,calibrated:true,segment:'test'}};
  const imu={ax:0,ay:0,az:9.8,yawRate:0,observedAt:100};
  const scan={yaw:0,ranges:Array<number|null>(360).fill(null),observedAt:100};
  const trace=Array.from({length:11},(_,i)=>({x:i*.02,y:0,heading:0}));
  let contact=false;
  const replay=new DockTraceReplay(trace,{start:trace[0],wheels,contact:()=>contact,check:()=>{}});
  assert.deepEqual(replay.update(wheels,imu,scan,100).duty,[68,68]);
  for(let i=1;i<=16;i++){
    const sample={...wheels,pose:{...wheels.pose!,x:i*.01}};
    assert.ok(replay.update(sample,imu,scan,100+i*1000).duty?.[0]);
  }
  const close={...wheels,pose:{...wheels.pose!,x:.175}};
  const offset=new DockTraceReplay(trace,{start:trace[0],wheels,contact:()=>false,check:()=>{}});
  for(let i=0;i<=18;i++)offset.update({...wheels,pose:{...wheels.pose!,x:i*.01}},imu,scan,100+i*100);
  const near=(x:number)=>({...wheels,pose:{...wheels.pose!,x,y:.012}});
  assert.deepEqual(offset.update(near(.193),imu,scan,2100).duty,[40,40]);
  assert.deepEqual(offset.update(near(.198),imu,scan,2200).duty,[0,0]);
  contact=true;
  assert.deepEqual(replay.update(close,imu,scan,17_100).duty,[0,0]);
  contact=false;
  assert.deepEqual(replay.update(close,imu,scan,17_150).duty,[0,0]);
  assert.equal(replay.update(close,imu,scan,17_300).result?.distanceCm,18);
  const deviating=new DockTraceReplay(trace,{start:trace[0],wheels,contact:()=>false,check:()=>{}});
  assert.throws(()=>deviating.update({...wheels,pose:{...wheels.pose!,y:.08}},imu,scan,100),/Fahrspur verlassen/);
});

test('dock odometry stays in the frame anchored at the start of the recording',()=>{
  const origin={x:7,y:3,yaw:0,track:.18,calibrated:true,segment:'test'};
  const start={x:1,y:2,heading:Math.PI/2};
  const wheels:WheelSample={left:0,right:0,observedAt:100,pose:{...origin,x:7.5}};
  const pose=dockOdometryPose(start,origin,wheels);
  assert.ok(Math.hypot(pose.x-1,pose.y-2.5)<1e-9);
  assert.equal(pose.heading,start.heading);
  assert.throws(()=>dockOdometryPose(start,origin,{...wheels,pose:{...origin,segment:'reset'}}),/zurückgesetzt/);
});

test('default gestures can be replaced, renamed and deleted; last room survives localization loss and restart',()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-movement-'));
  const store=new Store(directory);
  try{
    assert.deepEqual(store.hardwareMovements().map(item=>item.name),['Nicken','Kopfschütteln','Nach links schauen','Nach rechts schauen']);
    const steps=[{left:108,right:108,ms:200}];
    store.teachMovement('nicken',steps);
    assert.equal(store.hardwareMovements()[0].source,'recorded');
    store.editHardwareMovement('Nicken','Wippen');
    assert.deepEqual(store.taughtMovement('wippen'),steps);
    assert.equal(store.builtinMovements().nod,'Wippen');
    store.editHardwareMovement('Wippen',null);
    assert.equal(store.builtinMovements().nod,null);
    assert.equal(store.taughtMovement('Wippen'),undefined);

    store.createFloor('Erdgeschoss');
    const pose={x:.5,y:.5,heading:0};
    const room={kind:'room' as const,name:'Flur',vertices:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],arrival:pose};
    const map=store.saveDraft('Erdgeschoss',{width:10,height:10,resolution:.1,origin:{x:0,y:0},cells:Array(100).fill(0)},[room]);
    store.activate(map.floor,map.id);
    store.set('selectedFloor',map.floor);
    const robot=new Robot(store,true);
    robot.pose=pose;
    assert.equal(robot.state().lastRoom,'Flur');
    robot.pose=null;
    assert.equal(robot.state().room,null);
    assert.equal(new Robot(store,true).state().lastRoom,'Flur');
  }finally{store.db.close();rmSync(directory,{recursive:true,force:true});}
});
