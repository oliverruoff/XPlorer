import test from 'node:test';
import assert from 'node:assert/strict';
import {stationaryRefresh,navigationFault,type WheelSample} from '../software/server/hardware.ts';
import {scanObstruction} from '../software/server/navigation.ts';
const wheels:WheelSample={observedAt:1000,left:1,right:2,motorDuty:[0,0],pose:{segment:'a',calibrated:true,x:0,y:0,yaw:0,track:.18}};
const scan={observedAt:1019,yaw:-1.53589,ranges:Array<number|null>(360).fill(2)};
test('273 ms odometry: only an explicit, confirmed standstill permits a refresh',()=>{
  assert.ok(navigationFault(wheels,scan,1273));
  assert.ok(stationaryRefresh(wheels,scan,true,false,1273));
  assert.ok(!stationaryRefresh(wheels,scan,false,false,1273));
  assert.ok(!stationaryRefresh(wheels,scan,true,true,1273));
  assert.ok(!stationaryRefresh({...wheels,motorDuty:[0,110]},scan,true,false,1273));
  assert.ok(!stationaryRefresh(wheels,scan,true,false,1250));
  assert.ok(!stationaryRefresh(wheels,null,true,false,1273));
});
test('near-field obstacle beside support is reported with bearing',()=>{
  const ranges=scan.ranges.slice();ranges[34]=.15;
  assert.match(scanObstruction({...scan,ranges},.35)??'',/15 cm.*126° links/);
});
