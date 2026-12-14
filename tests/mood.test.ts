import test from 'node:test';
import assert from 'node:assert/strict';
import {mood,thought} from '../software/mood.ts';
test('mood follows trip and configured battery threshold',()=>{
  const read=(battery:number|null,charging=false,status='completed')=>mood({telemetry:{battery,charging},job:{action:'navigate-point',status}},30);
  assert.equal(read(null),'curious');
  assert.equal(read(30),'sleepy');
  assert.equal(read(20,true),'charging');
  assert.equal(read(20,false,'blocked'),'puzzled');
  assert.equal(read(60,false,'running'),'focused');
  assert.equal(read(60,false,'paused'),'patient');
  assert.equal(read(60,false,'localization required'),'lost');
  assert.notEqual(thought('curious',8),thought('curious',23));
});
