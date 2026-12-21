import assert from 'node:assert/strict';
import test from 'node:test';
import {lidarBehindAxle} from '../software/server/chassis.ts';
import {hasLidarRanges,navigationFault,type ScanSample,type WheelSample} from '../software/server/hardware.ts';
import {LocalizationEstimator} from '../software/server/localization.ts';

const origin={x:0,y:0,heading:0};
const wheel=(observedAt:number,x:number,segment='a'):WheelSample=>({
  left:0,right:0,observedAt,motorDuty:[90,90],
  pose:{x,y:0,yaw:0,track:.18,calibrated:true,segment}
});
const gyro=(observedAt:number,yawRate:number)=>({observedAt,yawRate,ax:0,ay:0,az:9.81});

test('map pose follows signed wheel movement indefinitely without a scan fix',()=>{
  const estimator=new LocalizationEstimator();
  estimator.anchor(origin,'map',wheel(0,0),0);
  for(let i=1;i<=36000;i++){
    const sample=wheel(i*100,i*.01);
    estimator.predict(sample,null,sample.observedAt);
    estimator.predict(sample,null,sample.observedAt);
  }
  assert.equal(estimator.mode(3600000),'dead_reckoning');
  assert.ok(Math.abs(estimator.pose!.x-360)<1e-8);
  estimator.predict(wheel(3600100,359.99),null,3600100);
  assert.ok(Math.abs(estimator.pose!.x-359.99)<1e-8);
  assert.equal(estimator.predict(wheel(3600200,0,'reset'),null,3600200),null);
});

test('gyro contributes to heading without moving the wheel axle in a pivot',()=>{
  const estimator=new LocalizationEstimator();
  estimator.anchor(origin,'map',wheel(0,0),0);
  estimator.predict(wheel(0,0),gyro(0,.8),0);
  estimator.predict(wheel(100,0),gyro(100,.8),100);
  const pose=estimator.pose!;
  assert.ok(pose.heading>.05);
  assert.ok(Math.abs(pose.x+lidarBehindAxle*Math.cos(pose.heading)-lidarBehindAxle)<1e-9);
  assert.ok(Math.abs(pose.y+lidarBehindAxle*Math.sin(pose.heading))<1e-9);
});

test('LiDAR timeout uses actual range data and expires at 300 ms',()=>{
  const scan:ScanSample={observedAt:1000,yaw:0,ranges:Array(360).fill(null)};
  assert.equal(hasLidarRanges(scan),false);
  assert.match(navigationFault(wheel(1000,0),scan,1000)!,/LiDAR/);
  scan.ranges[22]=1;
  assert.equal(navigationFault(wheel(1299,0),scan,1299),null);
  assert.match(navigationFault(wheel(1300,0),scan,1300)!,/LiDAR/);
});
