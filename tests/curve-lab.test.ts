import test from 'node:test';
import assert from 'node:assert/strict';
import {pursuit} from '../software/server/navigation.ts';
import {simulate} from '../software/sim/world.ts';

test('arc requests are mirrored, forward-only and bounded',()=>{
  for(const distance of [.421,.55,2]){
    let previous=180;
    for(let i=5;i<40;i++){
      const [inside,outside]=pursuit(i/100,distance);
      assert.deepEqual(pursuit(-i/100,distance),[outside,inside]);
      assert.equal(outside,180);
      assert.ok(inside>=108&&inside<outside&&inside<=previous);
      previous=inside;
    }
  }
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
