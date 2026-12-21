import test from 'node:test';
import assert from 'node:assert/strict';
import {heldByLoad,motorStep,straightSpeed} from '../software/sim/motor-model.ts';
import {simulate} from '../software/sim/world.ts';

test('straight drive uses the measured encoder profiles, not proportional PWM',()=>{
  for(const [command,speed] of [[108,.107352],[144,.173808],[180,.199368]]){
    assert.ok(Math.abs(straightSpeed(command)-speed)<1e-8);
    assert.equal(straightSpeed(-command),-straightSpeed(command));
  }
  assert.throws(()=>straightSpeed(125));
  assert.ok(motorStep(.2,0)>0&&motorStep(.2,0)<.2);
});

test('rolling momentum, static friction and breakaway are distinct',()=>{
  assert.ok(heldByLoad('resistance',108,0));
  assert.ok(!heldByLoad('resistance',108,.08));
  assert.ok(heldByLoad('lip',144,.05));
  assert.ok(!heldByLoad('lip',144,.18));
  assert.ok(!heldByLoad('lip',180,0));
});

test('bridge timing: ramp keeps launch, clears the strip and does not mask a stall',async t=>{
  const keys=['MOTOR','RAMP','CURVES','FLOW','ROLLING'].map(k=>'XPLORER_SIM_'+k);
  for(const k of keys){
    const old=process.env[k];
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
    process.env[k]='0';
  }
  const run=(model:string,ramp:boolean,scenario:'free'|'stall'|'rugHigh'='free')=>{
    process.env.XPLORER_SIM_MOTOR=model;
    process.env.XPLORER_SIM_RAMP=ramp?'1':'0';
    return simulate(scenario,42,'retry',0,1,true,'bridge');
  };
  const base=await run('floor',false),smooth=await run('floor',true);
  assert.ok(smooth.accelerationCost<base.accelerationCost);
  const sticky=await run('resistance',false);
  // The straight route no longer restarts on the strip for a localization check.
  assert.equal(sticky.heldMs,0);
  for(const r of [smooth,await run('resistance',true),await run('lip',true)]){
    assert.ok(!r.error&&r.stopped&&!r.collision&&r.miss<.1);
    assert.equal(r.heldMs,0);
    assert.equal(r.frames.find(f=>f.left!==0)?.left,180);
    assert.ok(r.frames.every(f=>Math.max(Math.abs(f.left),Math.abs(f.right))<=180));
  }
  process.env.XPLORER_SIM_MOTOR='resistance';
  const room=(flag:string)=>{
    process.env.XPLORER_SIM_RAMP=flag;
    return simulate('home',313,'retry',3,4,true,'bridge');
  };
  const old=await room('0'),assisted=await room('1');
  assert.ok(!old.error&&!assisted.error&&!assisted.collision&&assisted.stopped&&assisted.miss<.15);
  // The simulated 100 ms feedback sees a different restart sequence now
  // that the 80 cm localization stops are gone.
  assert.ok(assisted.heldMs<=old.heldMs+100);
  for(const scenario of ['stall','rugHigh'] as const){
    const blocked=await run('floor',true,scenario);
    assert.ok(blocked.stopped&&!blocked.collision&&blocked.error&&blocked.miss>1);
  }
});
