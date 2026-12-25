import test from 'node:test';
import assert from 'node:assert/strict';
import {cornerAim,pursuit} from '../software/server/navigation.ts';
import {rooms,simulate} from '../software/sim/world.ts';
import {demoGrid} from '../software/server/planning.ts';

test('arc requests are mirrored, forward-only and bounded',()=>{
  for(const distance of [.421,.55,2]){
    let previous=180;
    for(let i=5;i<40;i++){
      const [inside,outside]=pursuit(i/100,distance);
      assert.deepEqual(pursuit(-i/100,distance),[outside,inside]);
      assert.equal(outside,180);
      assert.ok([126,144,162].includes(inside));
      assert.ok(inside>=126&&inside<outside&&inside<=previous);
      previous=inside;
    }
  }
});

test('lookahead steers into a clear bend and rejects an occupied inner sweep',()=>{
  const map={id:'bend',floor:'test',grid:demoGrid(),annotations:[]};
  const pose={x:-1,y:0,heading:0},corner={...pose,x:-.76},next={...pose,x:0,y:.45};
  const scan={yaw:0,ranges:Array(360).fill(2),observedAt:100};
  const arc=cornerAim(map,pose,corner,next,scan);
  assert.ok(arc&&arc.left>0&&arc.left<arc.right);
  scan.ranges[205]=.37;
  assert.equal(cornerAim(map,pose,corner,next,scan),undefined);
  scan.ranges[205]=2;
  map.grid.cells[21*60+23]=100;
  assert.equal(cornerAim(map,pose,corner,next,scan),undefined);
});

test('Easy kitchen point: both wheels stay forward from launch through the bend',async t=>{
  for(const name of ['FLOW','CURVES','RAMP','ROLLING']){
    const key='XPLORER_SIM_'+name,old=process.env[key];
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
    process.env[key]='1';
  }
  const r=await simulate('home',42,'retry',2,5,true,'bridge',rooms[5].arrival);
  assert.ok(!r.error&&r.stopped&&!r.collision&&r.minGap>0&&r.miss<.1);
  const first=r.frames.findIndex(f=>f.left>0&&f.right>0);
  const last=r.frames.findLastIndex(f=>f.left||f.right);
  const run=r.frames.slice(first,last+1);
  assert.ok(run.some(f=>f.left!==f.right));
  assert.ok(run.every(f=>f.left>0&&f.right>0));
});

test('curves recover from the unmarked carpet turn stall',async t=>{
  const old=process.env.XPLORER_SIM_CURVES;
  t.after(()=>{if(old===undefined)delete process.env.XPLORER_SIM_CURVES;else process.env.XPLORER_SIM_CURVES=old;});
  process.env.XPLORER_SIM_CURVES='1';
  const r=await simulate('rugTurn',42,'retry',0,1,false);
  assert.ok(r.turnStalls>0&&r.stopped&&!r.collision&&!r.error&&r.miss<.1);
});

test('curves are opt-in and finish the office route safely',async t=>{
  const old=process.env.XPLORER_SIM_CURVES;
  t.after(()=>{if(old===undefined)delete process.env.XPLORER_SIM_CURVES;else process.env.XPLORER_SIM_CURVES=old;});
  for(const flag of ['0','1']){
    process.env.XPLORER_SIM_CURVES=flag;
    const r=await simulate('home',42,'retry',0,1,true,'bridge');
    assert.equal(r.error,'');
    assert.ok(r.stopped&&!r.collision&&r.miss<.1);
    assert.equal(r.frames.some(f=>f.left>0&&f.right>0&&f.left!==f.right),flag==='1');
  }
});
