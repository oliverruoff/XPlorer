import test from 'node:test';
import assert from 'node:assert/strict';
import {RollingFix} from '../software/server/rolling-fix.ts';

const at=(x:number,heading=0)=>({x,y:0,heading});
function sample(r:RollingFix,time:number,x:number,offset=.01,angle=0,score=.9,wheel=time){
  return r.sample(time,wheel,at(x),()=>({pose:at(x+offset,angle),score}));
}

test('correction follows motion and averages only the two residuals',()=>{
  const r=new RollingFix();
  assert.equal(sample(r,100,0),null);
  assert.equal(r.sample(100,100,at(0),()=>assert.fail('duplicate match')),null);
  const fix=sample(r,200,.028,.014,.01)!;
  assert.ok(Math.abs(fix.x-.04)<1e-8&&Math.abs(fix.heading-.005)<1e-8);
  r.reset();
  assert.equal(sample(r,300,.056),null);
});

test('reject stale, nonconsecutive, skewed or inconsistent measurements',()=>{
  for(const args of [[200,.03,.01,0,.9,170],[300,.03],[90,.03],[200,.001],[200,.06],
    [200,.03,.03],[200,.03,-.01],[200,.03,.01,.02],[200,.03,.01,0,.69]] as const){
    const r=new RollingFix();
    sample(r,100,0);
    const [ts,x,dx,a,s,w]=args;
    assert.equal(sample(r,ts,x,dx,a,s,w),null);
  }
});

test('a missing match breaks continuity',()=>{
  const r=new RollingFix();
  sample(r,100,0);
  assert.equal(r.sample(150,150,at(.01),()=>null),null);
  assert.equal(sample(r,200,.02),null);
});
