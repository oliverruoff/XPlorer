import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BatteryEstimate,forecastVoltage} from '../software/server/battery.ts';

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

test('voltage projection uses up to 24 readings and adapts to a new load',()=>{
  const start=1_796_000_000_000;
  const samples=Array.from({length:61},(_,index)=>({
    voltage:11.8-index*.001,current:.2,observedAt:start+index*10_000
  }));
  const latest=samples.at(-1)!;
  const result=forecastVoltage(samples,latest.observedAt)!;
  assert.ok(result.voltage<result.startVoltage-.04);
  assert.equal(result.sampleCount,24);
  assert.equal(result.points.length,20);
  assert.equal(Math.round(result.observedAt),latest.observedAt+600_000);
  assert.equal(forecastVoltage(samples,latest.observedAt+30_000),null);
  assert.equal(forecastVoltage(samples.slice(-2),latest.observedAt)?.provisional,true);
  assert.equal(forecastVoltage(samples.slice(-1),latest.observedAt),null);
  assert.equal(forecastVoltage(samples.filter((_,index)=>index<44||index>49),latest.observedAt)?.provisional,true);
  const steady=forecastVoltage(samples.map(sample=>({...sample,voltage:11.5})),latest.observedAt)!;
  assert.equal(steady.voltage,11.5);
  assert.ok(steady.low<steady.voltage&&steady.high>steady.voltage);
  const loadChange=forecastVoltage([...samples.slice(0,-1),{...latest,current:.6}],latest.observedAt)!;
  assert.equal(loadChange.sampleCount,1);
  assert.equal(loadChange.provisional,true);
});

test('noisy readings produce a bounded forecast with an uncertainty band',()=>{
  const start=1_796_000_000_000;
  const voltages=[12.14,12.12,12.15,12.136,12.07,12.086,12.059,12.09,12.112,12.12,
    12.124,12.112,12.125,12.122,12.1,12.105,12.106,12.095,12.125,12.1425];
  const samples=voltages.map((voltage,index)=>({voltage,current:0,observedAt:start+index*10_000}));
  const result=forecastVoltage(samples,samples.at(-1)!.observedAt)!;
  assert.ok(Math.abs(result.startVoltage-result.voltage)<.06);
  assert.ok(result.high-result.low>.05);
  assert.equal(result.provisional,true);
});

test('voltage projection follows a recent reversal and tapers it over time',()=>{
  const start=1_796_000_000_000;
  const samples=Array.from({length:61},(_,index)=>({
    voltage:index<=42?11.8-index*.002:11.716+(index-42)*.002,
    current:.2,observedAt:start+index*10_000
  }));
  const result=forecastVoltage(samples,samples.at(-1)!.observedAt)!;
  const firstRise=result.points[0].voltage-result.startVoltage;
  const lastRise=result.voltage-result.points.at(-2)!.voltage;
  assert.ok(firstRise>lastRise&&lastRise>0);
});
