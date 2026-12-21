import assert from 'node:assert/strict';
import test from 'node:test';
import {planDockExit,exitPose} from '../software/server/dock-exit.ts';
import {driveRoute} from '../software/server/navigation.ts';
import {segmentFree} from '../software/server/planning.ts';
import type {Revision} from '../software/server/schema.ts';

const start={x:0,y:-.122,heading:.05};
const fixture=():Revision=>({
  id:'living-room',floor:'Ground Floor',annotations:[],grid:{origin:{x:-1,y:-1},resolution:.025,width:80,height:80,
    cells:Array.from({length:6400},(_,i)=>i>=3200?100:0)}
});

test('a dock beside a wall gets an exit without changing the map or crossing a keep-out',()=>{
  const map=fixture(),before=structuredClone(map);
  assert.equal(segmentFree(map,start,start),false);
  const path=planDockExit(map,start);
  assert.ok(path?.length);
  assert.ok(segmentFree(map,path.at(-1)!,path.at(-1)!,.04));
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
      read:async()=>({pose,scan:{ranges,yaw:0,observedAt:now},wheels:{left:0,right:0,motorDuty:duty,observedAt:now}})
    });
    if(blocked){
      await assert.rejects(drive,/Hindernis/);
      assert.equal(moves,0);
    }else{
      assert.ok(await drive>.20);
      assert.ok(segmentFree(map,pose,pose));
    }
    assert.deepEqual(duty,[0,0]);
  });
}
