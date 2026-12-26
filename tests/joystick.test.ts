import assert from 'node:assert/strict';
import test from 'node:test';
import {joystickWheelDuty} from '../software/drive-speed.ts';

test('joystick gives proportional travel, turns and limited wheel commands',()=>{
  assert.deepEqual(joystickWheelDuty(0,0),[0,0]);
  assert.deepEqual(joystickWheelDuty(.06,0),[54,54]);
  assert.deepEqual(joystickWheelDuty(.06,0,'normal'),[72,72]);
  assert.deepEqual(joystickWheelDuty(.06,0,'fast'),[90,90]);
  assert.deepEqual(joystickWheelDuty(0,.55,'fast'),[-132,132]);
  assert.deepEqual(joystickWheelDuty(-.12,0),[-108,-108]);
  assert.deepEqual(joystickWheelDuty(0,.55),[-90,90]);
  assert.deepEqual(joystickWheelDuty(0,-.275),[45,-45]);
  const [left,right]=joystickWheelDuty(.12,-.55);
  assert.equal(left,108);
  assert.ok(right>0&&right<left);
});
