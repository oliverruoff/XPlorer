import {test} from 'node:test';
import assert from 'node:assert/strict';
import {alongRoute,tripTracker} from '../software/web/trip-progress.ts';

const route=[{x:0,y:0},{x:2,y:0},{x:2,y:0},{x:2,y:2}];

test('route progress follows bends and ignores zero-length turns',()=>{
  assert.deepEqual(alongRoute(route,{x:2.1,y:1}),{along:3,length:4});
  const track=tripTracker(false);
  assert.equal(track(route,route[3],500,true)?.percent,99);
});

test('pausing excludes idle time and replanning keeps distance already covered',()=>{
  const track=tripTracker(false);
  track(route,route[0],0,true);
  const first=track(route,route[1],10000,true);
  assert.equal(first?.percent,50);
  track(route,route[1],10001,false);
  assert.deepEqual(track(route,route[1],70000,true),first);
  const newPath=[route[1],{x:3,y:0},{x:3,y:2},route[3]];
  assert.equal(track(newPath,newPath[0],70100,true)?.percent,33);
  assert.equal(track(newPath,newPath[1],75100,true)?.percent,50);
});
