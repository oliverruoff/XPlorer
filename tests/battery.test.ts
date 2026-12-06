import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BatteryEstimate} from '../software/server/battery.ts';

test('battery display ignores brief voltage spikes and estimates runtime from smoothed discharge',()=>{
  const estimate=new BatteryEstimate();
  const start=1_796_000_000_000;
  for(let second=0;second<=6;second++) estimate.update({voltage:11.25,current:.2,observedAt:start+second*1000});
  assert.deepEqual(estimate.reading(4,start+6000),{percent:50,dischargeAmps:.2,remainingMinutes:600});
  estimate.update({voltage:11.65,current:.6,observedAt:start+6200});
  const after=estimate.reading(4,start+6200)!;
  assert.equal(after.percent,50);
  assert.ok(after.remainingMinutes!>580&&after.remainingMinutes!<600);
  assert.equal(estimate.reading(null,start+6200)?.remainingMinutes,null);
  assert.equal(estimate.reading(4,start+7800),null);
});

test('near-zero pack current does not generate a runtime estimate',()=>{
  const estimate=new BatteryEstimate();
  const start=1_796_000_000_000;
  for(let second=0;second<=6;second++) estimate.update({voltage:12.22,current:.0013,observedAt:start+second*1000});
  assert.deepEqual(estimate.reading(4,start+6000),{percent:86,dischargeAmps:null,remainingMinutes:null});
});
