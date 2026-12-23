import assert from 'node:assert/strict';
import test from 'node:test';
import {checkDockReverseTrack,dockEntrySweep,dockExitClear,dockReverseDuty,planDockExit,exitPose,wrapDockAngle} from '../software/server/dock-exit.ts';
import {driveRoute} from '../software/server/navigation.ts';
import {dockSegmentFree,segmentFree} from '../software/server/planning.ts';
import type {Revision} from '../software/server/schema.ts';

const start={x:0,y:-.122,heading:.05};

test('odometry-only exit steers back from either side without driving forward',()=>{
  for(const side of [-1,1]){
    let back=.08,lateral=side*.023,heading=side*-.10;
    for(let i=0;i<300&&back<.396;i++){
      const [left,right]=dockReverseDuty(back,lateral,heading);
      assert.ok(left<0&&right<0);
      const travel=(left+right)*.0007*.035/2;
      back-=travel*Math.cos(heading);
      lateral+=travel*Math.sin(heading);
      heading+=(right-left)*.0007*.035/.18;
    }
    assert.ok(back>=.396);
    assert.ok(Math.abs(lateral)<.012);
    assert.ok(Math.abs(heading)<.085);
  }
  assert.throws(()=>dockReverseDuty(.1,.04,0),/sichere Spurkorrektur/);
});

test('the pivot accepts the same bounded track deviation as reversing',()=>{
  assert.doesNotThrow(()=>checkDockReverseTrack(.4,.026,.13));
  assert.throws(()=>checkDockReverseTrack(.4,.036,.13),/sichere Spurkorrektur/);
});
const fixture=():Revision=>({
  id:'living-room',floor:'Ground Floor',annotations:[],grid:{origin:{x:-1,y:-1},resolution:.025,width:80,height:80,
    cells:Array.from({length:6400},(_,i)=>i>=3200?100:0)}
});

test('a dock beside a wall gets an exit without changing the map or crossing a keep-out',()=>{
  const map=fixture(),before=structuredClone(map);
  assert.equal(segmentFree(map,start,start),false);
  const path=planDockExit(map,start);
  assert.deepEqual(path,[exitPose(start,{distance:.4})]);
  assert.deepEqual(map,before);
  map.annotations.push({kind:'keep-out',name:'Thin boundary',vertices:[
    {x:-.22,y:-.6},{x:-.218,y:-.6},{x:-.218,y:0},{x:-.22,y:0}
  ]});
  assert.equal(planDockExit(map,start),null);
});

for(const blocked of [false,true]){
  test(`slow exit from a wall-side dock ${blocked?'stops for a rear obstacle':'reaches open space'}`,async()=>{
    const map=fixture(),path=planDockExit(map,start)!;
    let pose=start,now=1000,duty:[number,number]=[0,0],moves=0;
    const clock={now:()=>now,advance:async(ms:number)=>{
      if(duty[0]<0&&duty[1]<0)pose=exitPose(pose,{distance:.050*ms/1000});
      else if(duty[0]!==duty[1])pose=exitPose(pose,{turn:Math.sign(duty[1]-duty[0])*.48*ms/1000});
      now+=ms;
    }};
    const ranges=Array<number>(360).fill(2);
    if(blocked)ranges[0]=.12;
    const drive=driveRoute(map,start,path,new AbortController().signal,{
      clock,dockExit:true,pose(){},drive(left,right){duty=[left,right];if(left||right)moves++;},
      read:async()=>({pose,scan:{ranges,yaw:0,observedAt:now},wheels:{left:0,right:0,motorDuty:duty,observedAt:now,
        pose:{x:pose.x,y:pose.y,yaw:pose.heading,segment:'test',calibrated:true,track:.18}}})
    });
    if(blocked){
      await assert.rejects(drive,/Hindernis/);
      assert.equal(moves,0);
    }else{
      assert.ok(Math.abs(await drive-.4)<.007);
      assert.ok(segmentFree(map,pose,pose));
    }
    assert.deepEqual(duty,[0,0]);
  });
}

test('dock exit pivots about the axle and stops at 180 degrees',async()=>{
  const map=fixture();
  const start={x:0,y:-.45,heading:.05};
  const target=exitPose(start,{turn:Math.PI});
  let pose=start,now=1000,duty:[number,number]=[0,0];
  const clock={now:()=>now,advance:async(ms:number)=>{
    pose=exitPose(pose,{turn:(duty[1]-duty[0])*.005*ms/1000});
    now+=ms;
  }};
  await driveRoute(map,start,[target],new AbortController().signal,{
    clock,dockExit:true,pose(){},drive(left,right){duty=[left,right];},
    read:async()=>({pose,scan:{ranges:Array<number>(360).fill(2),yaw:0,observedAt:now},
      wheels:{left:0,right:0,motorDuty:duty,observedAt:now,velocityMode:true}})
  });
  assert.ok(Math.abs(wrapDockAngle(pose.heading-target.heading))<=.025);
  assert.ok(Math.hypot(pose.x-target.x,pose.y-target.y)<.003);
  assert.deepEqual(duty,[0,0]);
});

test('straight dock entry uses the chassis corners and still rejects cells in its sweep',()=>{
  const map=fixture();
  map.grid.cells.fill(0);
  const target={x:0,y:0,heading:0},back=exitPose(target,{distance:.4});
  const sweep=dockEntrySweep(back,target);
  map.grid.cells[45*80+43]=100;
  assert.equal(dockSegmentFree(map,back,target),false);
  assert.equal(dockExitClear(map,sweep),true);
  map.grid.cells[43*80+36]=100;
  assert.equal(dockExitClear(map,sweep),false);
});
