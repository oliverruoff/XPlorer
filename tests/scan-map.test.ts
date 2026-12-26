import assert from 'node:assert/strict';
import {test} from 'node:test';
import {scanMatcher,stationaryGrid} from '../software/server/scan-map.ts';
import {LocalizationEstimator,StationaryRecovery} from '../software/server/localization.ts';
import {setTimeout as delay} from 'node:timers/promises';
import type {WheelSample} from '../software/server/hardware.ts';
import type {Revision} from '../software/server/schema.ts';

const room=[[-2,-1.7],[.7,-1.7],[.7,-1],[2.5,-1],[2.5,2],[-2,2]];

function sample(x=0,y=0,heading=0,vertices=room) {
  return {yaw:null,observedAt:Date.now(),ranges:Array.from({length:360},(_,index)=>{
    const angle=(index-180)*Math.PI/180+heading;
    const dx=Math.cos(angle),dy=Math.sin(angle);
    const distances=vertices.map(([ax,ay],i)=>{
      const [bx,by]=vertices[(i+1)%vertices.length], sx=bx-ax,sy=by-ay;
      const determinant=dx*sy-dy*sx;
      const ray=((ax-x)*sy-(ay-y)*sx)/determinant;
      const segment=((ax-x)*dy-(ay-y)*dx)/determinant;
      return ray>0&&segment>=0&&segment<=1?ray:Infinity;
    });
    const distance=Math.min(...distances);
    return Number.isFinite(distance)?distance:null;
  })};
}

test('stationary capture preserves unknown cells and can match after carrying and rotating',()=>{
  const grid=stationaryGrid(sample());
  assert.ok(grid);
  assert.ok(grid.cells.includes(-1));
  assert.ok(grid.cells.includes(0));
  assert.ok(grid.cells.includes(100));
  const result=scanMatcher(grid)(sample(.55,.45,.5));
  assert.ok(result);
  assert.ok(Math.hypot(result.pose.x-.55,result.pose.y-.45)<.2);
  assert.ok(Math.abs(result.pose.heading-.5)<.2);
});

test('missing returns and symmetric headings do not produce a location',()=>{
  const symmetric=[[-2,-2],[2,-2],[2,2],[-2,2]];
  const scan=sample(0,0,0,symmetric);
  assert.equal(stationaryGrid({...scan,ranges:Array(360).fill(null)}),null);
  const grid=stationaryGrid(scan);
  assert.ok(grid);
  assert.equal(scanMatcher(grid)(scan),null);
});

test('after a moving sensor gap recovery needs independent stationary scans',async t=>{
  const map={id:'map',grid:stationaryGrid(sample())!} as Revision;
  const recovery=new StationaryRecovery();
  t.after(()=>recovery.reset());
  const w:WheelSample={observedAt:0,left:0,right:0,motorDuty:[90,90],
    pose:{x:0,y:0,yaw:0,track:.18,calibrated:true,segment:'a'}};
  const estimator=new LocalizationEstimator();
  estimator.anchor({x:0,y:0,heading:0},map.id,{...w},0);
  w.observedAt=2082;
  assert.equal(estimator.predict({...w},null,2082),null);
  const scan={...sample(.55,.45,.5),yaw:0,observedAt:2082};
  assert.equal(recovery.check(map,w,scan,2082),null);
  w.motorDuty=[0,0];
  for(let i=0;i<20;i++){
    assert.equal(recovery.check(map,w,scan,2082),null);
    await delay(10);
  }
  for(let i=1;i<=200;i++){
    const now=2082+i*10;
    const fix=recovery.check(map,{...w,observedAt:now},{...scan,observedAt:now},now);
    if(fix){
      assert.ok(Math.hypot(fix.x-.55,fix.y-.45)<.2);
      return;
    }
    await delay(10);
  }
  assert.fail('no confirmed position');
});

test('independent scans correct a continuous estimate',async t=>{
  const grid=stationaryGrid(sample());
  assert.ok(grid);
  const map={id:'map',grid} as Revision;
  const estimator=new LocalizationEstimator();
  t.after(()=>estimator.close());
  const wheels=(observedAt:number):WheelSample=>({
    observedAt,left:0,right:0,motorDuty:[0,0],
    pose:{x:0,y:0,yaw:0,track:.18,calibrated:true,segment:'a'}
  });
  estimator.anchor({x:.10,y:0,heading:0},map.id,wheels(0),0);
  for(let at=200;at<=1800;at+=200){
    estimator.predict(wheels(at),null,at);
    await estimator.correct(map,{...sample(),yaw:0,observedAt:at},at);
  }
  assert.ok(estimator.lastFix!>0);
  assert.ok(Math.abs(estimator.pose!.x)<.10);
});

test('two consistent global scans replace a wrong room in one update',async t=>{
  const grid=stationaryGrid(sample());
  assert.ok(grid);
  const map:Revision={...({id:'map',grid} as Revision),annotations:[]};
  const estimator=new LocalizationEstimator();
  t.after(()=>estimator.close());
  const wheels=(observedAt:number):WheelSample=>({
    observedAt,left:0,right:0,motorDuty:[0,0],
    pose:{x:0,y:0,yaw:0,track:.18,calibrated:true,segment:'a'}
  });
  const wrong={x:5,y:-4,heading:-1};
  estimator.anchor(wrong,map.id,wheels(0),0);
  for(let at=200;at<=1800;at+=200){
    estimator.predict(wheels(at),null,at);
    await estimator.correct(map,{...sample(.55,.45,.5),yaw:0,observedAt:at},at);
    if(at<1800)assert.deepEqual(estimator.pose,wrong);
  }
  assert.equal(estimator.jumps,1);
  assert.ok(Math.hypot(estimator.pose!.x-.55,estimator.pose!.y-.45)<.2);
  assert.ok(Math.abs(estimator.pose!.heading-.5)<.2);
});
