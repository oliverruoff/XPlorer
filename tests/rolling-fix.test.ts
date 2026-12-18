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

test('staggered scans correct the current pose without stepping back to scan time',()=>{
  const r=new RollingFix();
  const scan=(observedAt:number)=>({observedAt,yaw:0,ranges:[]});
  const match=(s:{observedAt:number},p:ReturnType<typeof at>)=>{
    assert.ok(Math.abs(p.x-s.observedAt*.0002)<1e-8);
    return {pose:at(p.x+.01),score:.9};
  };
  assert.equal(r.moving(scan(150),100,at(.02),match),null);
  assert.equal(r.moving(scan(250),200,at(.04),match),null);
  const fix=r.moving(scan(350),300,at(.06),match);
  assert.ok(fix&&Math.abs(fix.x-.07)<1e-8);
  r.reset();
  assert.equal(r.moving(scan(450),400,at(.08),match),null);
  assert.equal(r.moving(scan(550),500,at(.10,.2),()=>assert.fail('interpolated a turn')),null);
});
