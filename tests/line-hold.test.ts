import test from 'node:test';
import assert from 'node:assert/strict';
import {LineHold} from '../software/server/line-hold.ts';

const sample=(yaw:number,observedAt:number,segment='a')=>({left:0,right:0,velocityMode:true,curveReady:true,observedAt,
  pose:{x:0,y:0,yaw,track:.18,calibrated:true,segment}});
for(const dir of [-1,1])test(`straight ${dir}: correct accumulated yaw, damp overshoot and reset on turn`,()=>{
  const hold=new LineHold(),speed=dir*108;
  const step=(yaw:number,t:number)=>hold.update(speed,speed,sample(yaw,t),t);
  assert.deepEqual(step(0,0),[speed,speed]);
  const [l,r]=step(.03,100);
  assert.ok(l>r&&Math.max(Math.abs(l),Math.abs(r))===108);
  const [a,b]=step(.005,200);
  assert.ok(a<b);
  assert.deepEqual(hold.update(70,80,null,210),[70,80]);
  assert.deepEqual(step(.5,300),[speed,speed]);
  assert.deepEqual(hold.update(speed,speed,sample(.5,300),510),[0,0]);
  assert.deepEqual(hold.update(speed,speed,sample(.5,530,'b'),530),[0,0]);
});
