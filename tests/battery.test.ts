import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BatteryEstimate,DockContact,VoltageChargingEstimate,batteryCharge,estimateVoltageRuntime,forecastVoltage,possibleDockContact} from '../software/server/battery.ts';
import {defaultCharging} from '../software/server/schema.ts';

test('only current into the pack counts, including tiny charge without a voltage edge',()=>{
  for(const lowLoad of [true,false])for(const current of [0,.003,.6,-.001,-.3]){
    const dock=new DockContact();
    const sample={current,voltage:12.5,observedAt:0};
    assert.equal(possibleDockContact(sample),current<0);
    for(let i=1;i<=8;i++)dock.update({...sample,observedAt:i*400},false,defaultCharging,lowLoad);
    assert.equal(dock.connected,current<0);
  }
});

test('dock contact rejects load drops even when voltage rebounds and the robot stops driving',()=>{
  const dock=new DockContact();
  let observedAt=0;
  const readings=(current:number,voltage:number,moving=false)=>Array.from({length:8},()=>{
    observedAt+=400;
    return dock.update({current,voltage,observedAt},moving);
  }).filter(Boolean).length;
  assert.equal(readings(.75,11.8),0);
  assert.equal(readings(.35,12.08),0);
  assert.equal(readings(1.2,11.6,true),0);
  assert.equal(readings(.12,12.12),0);
  assert.equal(dock.connected,false);
});

test('discharge interrupts initial confirmation, but a small LiDAR draw preserves confirmed contact',()=>{
  const dock=new DockContact();
  let observedAt=0;
  const readings=(currents:number[],lowLoad:boolean)=>{
    for(const current of currents) {
      observedAt+=400;
      dock.update({current,voltage:12,observedAt},false,defaultCharging,lowLoad);
    }
  };
  readings([-.03,-.028,.05,-.03,-.025,-.024],true);
  assert.equal(dock.connected,false);
  readings([-.03,-.03,-.03],true);
  assert.equal(dock.connected,true);
  readings([.11,.12,.17,.12,.115,.12],false);
  assert.equal(dock.needsLowLoadCheck,true);
  assert.equal(dock.connected,true);
  dock.update(null,false);
  assert.equal(dock.connected,true);
  readings([.44,.43,.42,.44,.41,.43],true);
  assert.equal(dock.connected,false);
  readings([-.065,-.07,-.068,-.04,-.069,-.066],true);
  assert.equal(dock.connected,true);
});

test('one contact per visit despite a full pack, transient discharge and gaps in power readings',()=>{
  const dock=new DockContact();
  let observedAt=0,contacts=0;
  const feed=(current:number,count:number)=>{
    for(let i=0;i<count;i++){
      observedAt+=200;
      if(dock.update({current,voltage:12.5,observedAt},false))contacts++;
    }
  };
  feed(-.3,10);
  assert.equal(contacts,1);
  for(const [current,count] of [[0,60],[.003,60],[.43,9]]){
    feed(current,count);
    assert.equal(dock.connected,true);
    observedAt+=2000;
    feed(-.001,15);
    assert.equal(dock.connected,true);
    assert.equal(contacts,1);
  }
  feed(.4,9);
  dock.update(null,false);
  feed(.4,1);
  assert.equal(dock.connected,true);
  feed(.4,9);
  assert.equal(dock.connected,false);
  feed(-.3,20);
  assert.equal(contacts,2);
});

test('a stale or repeated negative sample cannot confirm contact',()=>{
  const dock=new DockContact();
  for(const observedAt of [100,100,100,100,100,1700,2100,2500,2900])
    dock.update({current:-.06,voltage:12,observedAt},false);
  assert.equal(dock.connected,false);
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
