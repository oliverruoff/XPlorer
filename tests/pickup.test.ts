import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PickupReaction} from '../software/server/pickup.ts';

test('pickup needs sustained tilt while parked, then a return to level',()=>{
  const pickup=new PickupReaction();
  let time=1000;
  const feed=(count:number,ax:number,az:number,parked=true)=>{
    const reactions=[];
    for(let i=0;i<count;i++){
      time+=200;
      const mood=pickup.update({ax,ay:0,az,yawRate:0,observedAt:time},parked,time);
      if(mood)reactions.push(mood);
    }
    return reactions.length;
  };
  assert.equal(feed(6,0,9.81),0);
  assert.equal(feed(1,0,11.3),0);
  assert.equal(feed(8,0,9.81),0);
  assert.equal(feed(4,2.4,9.51),0);
  assert.equal(feed(1,2.5,11),0);
  assert.equal(feed(4,3.4,9.2),1);
  assert.equal(feed(1,2.5,11),0);
  assert.equal(feed(15,3.4,9.2),0);
  assert.equal(feed(6,0,9.81),0);
  assert.equal(feed(1,2.5,11,false),0);
  assert.equal(feed(4,3.4,9.2,false),0);
});

test('a held tilt can trigger at standby poll rates without a sampled impulse',()=>{
  const pickup=new PickupReaction([.31,-.2,11.5]);
  const sample=(t:number,ax:number,az:number)=>pickup.update({ax,ay:-.2,az,yawRate:.02,observedAt:t},true,t);
  for(const t of [1000,2000,3000])assert.equal(sample(t,.31,11.5),undefined);
  assert.equal(sample(4000,4.2,10.7),undefined);
  assert.ok(sample(5000,4.2,10.7));
  assert.equal(sample(6000,4.2,10.7),undefined);
});
