import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BatteryEstimate,DockContact,VoltageChargingEstimate,batteryCharge,estimateVoltageRuntime,forecastVoltage} from '../software/server/battery.ts';
import {defaultCharging} from '../software/server/schema.ts';

test('dock contact rejects an unannounced load drop and confirms supported charging edges',()=>{
  const dock=new DockContact();
  let observedAt=0;
  const readings=(current:number,voltage:number,settings=defaultCharging)=>Array.from({length:6},()=>{
    observedAt+=400;
    return dock.update({current,voltage,observedAt},false,settings);
  }).filter(Boolean).length;
  assert.equal(readings(.75,11.8),0);
  assert.equal(readings(.35,11.9),0);
  assert.equal(dock.connected,false);
  assert.equal(readings(-.08,11.98),1);
  assert.equal(readings(-.08,11.98),0);
  assert.equal(readings(.35,11.9),0);
  assert.equal(dock.connected,false);
  assert.equal(readings(.75,11.8),0);
  assert.equal(readings(.35,12.08),1);
  const netOnly={...defaultCharging,detectUnderLoad:false};
  assert.equal(readings(.75,11.8,netOnly),0);
  assert.equal(readings(.35,12.08,netOnly),0);
  assert.equal(readings(-.08,12.08,netOnly),1);
});

test('a known position away from the dock clears indirect charging without discarding net charging',()=>{
  const dock=new DockContact();
  let observedAt=0;
  const readings=(current:number,voltage:number,allowIndirect:boolean)=>{
    for(let i=0;i<6;i++) {
      observedAt+=400;
      dock.update({current,voltage,observedAt},false,defaultCharging,allowIndirect);
    }
  };
  readings(.75,11.8,true);
  readings(.35,12.08,true);
  assert.equal(dock.connected,true);
  readings(.35,12.08,false);
  assert.equal(dock.connected,false);
  readings(.75,11.8,false);
  readings(.35,12.08,false);
  assert.equal(dock.connected,false);
  readings(-.08,12.08,false);
  assert.equal(dock.connected,true);
});

test('a manual arrival compares against the stationary load before driving only at a known dock',()=>{
  for(const atDock of [false,true]){
    const dock=new DockContact();
    let observedAt=0;
    const sample=(current:number,voltage:number,moving=false,atKnownDock=false)=>
      dock.update({current,voltage,observedAt:observedAt+=400},moving,defaultCharging,true,atKnownDock);
    for(let i=0;i<8;i++)sample(.44,11.89);
    for(let i=0;i<12;i++)sample(2,11.4,true);
    for(let i=0;i<8;i++)sample(-.02,12.15,false,atDock);
    assert.equal(dock.connected,atDock);
  }
});

test('3S battery display leaves a conservative reserve near empty',()=>{
  assert.equal(batteryCharge(10.3),0);
  assert.equal(batteryCharge(10.5),0);
  assert.equal(batteryCharge(10.8),.10);
  assert.equal(batteryCharge(11.1),.25);
  assert.equal(batteryCharge(12.6),1);
});

test('charging estimate requires a sustained stationary rise and ignores motor recovery',()=>{
  const estimate=new VoltageChargingEstimate();
  const start=1_796_000_000_000;
  const sample=(seconds:number,voltage:number,moving=false)=>estimate.update({
    voltage,current:0,observedAt:start+seconds*1000
  },moving);
  for(let second=0;second<=12;second++) sample(second,11+.002*second);
  assert.equal(estimate.detected(start+12_000),true);
  sample(13,11.02,true);
  assert.equal(estimate.detected(start+13_000),false);
  for(let second=14;second<=40;second++) sample(second,second<19?11+(second-13)*.045:11.27);
  assert.equal(estimate.detected(start+40_000),false);
  for(let second=41;second<=65;second++) sample(second,11.27+(second-40)*.003);
  assert.equal(estimate.detected(start+65_000),true);
  assert.equal(estimate.detected(start+81_000),false);
  estimate.update(null,false);
  assert.equal(estimate.detected(start+65_000),false);
});

test('header runtime extrapolates falling pack voltage regardless of shunt readings',()=>{
  const start=1_796_000_000_000;
  const samples=Array.from({length:19},(_,index)=>({
    voltage:11.4-index*.01,current:0,observedAt:start+index*10_000
  }));
  const now=samples.at(-1)!.observedAt;
  assert.equal(estimateVoltageRuntime(samples,now),12);
  assert.equal(estimateVoltageRuntime(samples.map((sample,index)=>({...sample,current:index%3})),now),12);
  assert.equal(estimateVoltageRuntime(samples.map(sample=>({...sample,voltage:11.4})),now),null);
  assert.equal(estimateVoltageRuntime(samples,now+30_000),null);
});

test('battery display ignores brief voltage spikes and estimates runtime from smoothed discharge',()=>{
  const estimate=new BatteryEstimate();
  const start=1_796_000_000_000;
  for(let second=0;second<=6;second++) estimate.update({voltage:11.25,current:.2,observedAt:start+second*1000});
  assert.deepEqual(estimate.reading(4,start+6000),{percent:35,dischargeAmps:.2,remainingMinutes:420});
  estimate.update({voltage:11.65,current:.6,observedAt:start+6200});
  const after=estimate.reading(4,start+6200)!;
  assert.equal(after.percent,35);
  assert.ok(after.remainingMinutes!>=410&&after.remainingMinutes!<=420);
  assert.equal(estimate.reading(null,start+6200)?.remainingMinutes,null);
  assert.equal(estimate.reading(4,start+7800),null);
});

test('near-zero pack current does not generate a runtime estimate',()=>{
  const estimate=new BatteryEstimate();
  const start=1_796_000_000_000;
  for(let second=0;second<=6;second++) estimate.update({voltage:12.22,current:.0013,observedAt:start+second*1000});
  assert.deepEqual(estimate.reading(4,start+6000),{percent:89,dischargeAmps:null,remainingMinutes:null});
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
