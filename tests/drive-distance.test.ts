import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import driveDistance from '../software/agent/tools/drive-distance.ts';
import {Robot} from '../software/server/robot.ts';
import {Store} from '../software/server/store.ts';
import {driveRoute} from '../software/server/navigation.ts';

const start={x:0,y:0,heading:Math.PI/2};
const grid={width:60,height:60,resolution:.1,origin:{x:-3,y:-3},cells:Array(3600).fill(0)};

test('chat requests straight travel in remote mode without replacing a paused job',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'xplorer-distance-'));
  const store=new Store(dir);
  t.after(()=>{store.db.close();rmSync(dir,{recursive:true,force:true})});
  store.createFloor('test');
  const revision=store.saveDraft('test',grid);
  store.activate('test',revision.id);
  const robot=new Robot(store,false);
  robot.select('test');
  robot.pose=start;
  const gate=Promise.withResolvers<number>();
  let calls=0;
  robot.hardwareNavigation=async(_map,path)=>{
    calls++;
    assert.equal(robot.navigating,true);
    assert.equal(path.length,1);
    assert.ok(Math.abs(path[0].x)<1e-6);
    assert.equal(path[0].y,1);
    return gate.promise;
  };
  const tool=driveDistance(robot);
  const run=tool.execute('test',{distance:1},undefined);
  // The tool awaits LiDAR preparation even when the fixture has no relay.
  await Promise.resolve();
  const id=robot.job!.id;
  robot.controlNavigation(id,'pause');
  assert.throws(()=>robot.command('drive-distance',{distance:1}),/bereits/);
  assert.equal(robot.job?.id,id);
  robot.controlNavigation(id,'resume');
  gate.resolve(.99);
  const result=await run;
  assert.equal(JSON.parse(result.content[0].text).displacement,.99);
  assert.equal(robot.mode,'remote');
  assert.equal(calls,1);
});

for(const direction of [1,-1])for(const obstacle of [false,true]){
  test(`straight travel ${direction} m, obstruction=${obstacle}`,async()=>{
    const map={id:'test',floor:'test',grid,annotations:[]};
    let now=0,duty=0,y=0;
    const run=driveRoute(map,start,[{...start,y:direction}],AbortSignal.timeout(3000),{
      straightOnly:true,
      clock:{now:()=>now,advance:async ms=>{now+=ms;y+=Math.sign(duty)*.01}},
      async read(){
        const ranges=Array(360).fill(2);
        if(obstacle&&Math.abs(y)>.2)ranges[direction===1?180:0]=.22;
        return {scan:{ranges,yaw:0,observedAt:now},wheels:{left:0,right:0,observedAt:now,
          pose:{x:0,y,yaw:start.heading,track:.18,calibrated:true,segment:'test'}}};
      },
      drive(left,right){
        assert.equal(left,right);
        if(left)assert.equal(Math.sign(left),direction);
        duty=left;
      },
      pose(){},
      help:async()=>assert.fail('no recovery for distance requests')
    },false);
    if(obstacle){
      await assert.rejects(run,/Hindernis|blockiert/);
      assert.ok(Math.abs(y)<.25);
    }else assert.ok(Math.abs(await run-1)<=.021);
    assert.equal(duty,0);
  });
}
