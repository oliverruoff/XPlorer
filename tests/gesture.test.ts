import assert from 'node:assert/strict';
import test from 'node:test';
import {GestureMotion} from '../software/server/gesture.ts';
import type {ImuSample,ScanSample,WheelSample} from '../software/server/hardware.ts';

const imu=(observedAt:number,yawRate=0):ImuSample=>({ax:0,ay:0,az:9.8,yawRate,observedAt});
const wheels=(x=0,yaw=0):WheelSample=>({
  left:0,right:0,observedAt:0,motorDuty:[0,0],pose:{x,y:0,yaw,track:.18,calibrated:true,segment:'test'}
});
const scan:ScanSample={ranges:Array(360).fill(2),yaw:0,observedAt:0};

test('nod alternates twice and stops at the original position',()=>{
  const motion=new GestureMotion('nod',wheels(),imu(0),0);
  let time=0,position=0;
  for(const [duty,x] of [[108,.018],[-108,0],[108,.018],[-108,0]]){
    assert.deepEqual(motion.update(wheels(position),imu(time),null,time).duty,[duty,duty]);
    time+=65;
    assert.deepEqual(motion.update(wheels(x),imu(time),scan,time).duty,[0,0]);
    time+=105;
    position=x;
  }
  assert.equal(motion.update(wheels(),imu(time),scan,time).result?.peakDistanceCm,1.8);
});

test('look left reports gyro rotation and rejects a close obstacle or sensor dropout',()=>{
  const motion=new GestureMotion('look-left',wheels(),imu(0),0);
  assert.deepEqual(motion.update(wheels(),imu(0),scan,0).duty,[-108,108]);
  assert.deepEqual(motion.update(wheels(0,.3),imu(100,6),scan,100).duty,[-108,108]);
  assert.deepEqual(motion.update(wheels(0,.62),imu(200,.4),scan,200).duty,[0,0]);
  assert.equal(motion.update(wheels(0,.62),imu(370),scan,370).result?.gyroDegrees,37);
  const blocked={...scan,ranges:[...scan.ranges]};
  blocked.ranges[180]=.08;
  const shake=new GestureMotion('shake',wheels(),imu(0),0);
  assert.throws(()=>shake.update(wheels(),imu(0),blocked,0),/Hindernis/);
  assert.throws(()=>shake.update(wheels(),imu(260),scan,260),/Gyro-Messung/);
});
