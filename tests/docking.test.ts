import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Robot} from '../software/server/robot.ts';
import {Store} from '../software/server/store.ts';
import {defaultDocking,type Pose} from '../software/server/schema.ts';
import {dockSegmentFree,segmentFree} from '../software/server/planning.ts';
import {corridor} from '../software/server/corridor.ts';

function fixture(t:TestContext,simulated:boolean) {
  const directory=mkdtempSync(join(tmpdir(),'xplorer-docking-'));
  const store=new Store(directory);
  const robot=new Robot(store,simulated);
  t.after(()=>{robot.stop();store.db.close();rmSync(directory,{recursive:true,force:true});});
  store.createFloor('Test');
  const map=store.saveDraft('Test',{width:60,height:60,resolution:.1,origin:{x:-3,y:-3},cells:Array(3600).fill(0)});
  store.activate(map.floor,map.id);
  robot.select(map.floor);
  robot.pose={x:1,y:0,heading:Math.PI};
  robot.command('remember-position',{name:'Ladestation',revision:map.id,dock:{...robot.pose,heading:0}});
  const dock=store.revision(robot.revision!).annotations[0];
  assert.deepEqual(dock,{kind:'dock',name:'Ladestation',approach:{x:1,y:0,heading:0},finalApproach:true});
  robot.pose={x:-.5,y:0,heading:0};
  return robot;
}

test('parked without current: reverse uses only the departure and requires a valid anchor',async t=>{
  const robot=fixture(t,false);
  robot.pose={x:1,y:0,heading:0};
  robot.updatePower({voltage:12,current:.4,observedAt:Date.now()});
  assert.equal(robot.dockDeparture,null);
  robot.dockAnchorValid=()=>true;
  assert.equal(robot.dockDeparture,'station');
  const phases:string[]=[];
  robot.hardwareUndock=async()=>{phases.push('exit');return {distance:.4,angle:Math.PI};};
  robot.prepareDock=async()=>{phases.push('locate');robot.pose={x:.6,y:0,heading:Math.PI};};
  robot.hardwareNavigation=async()=>{phases.push('extra');return .5;};
  robot.command('drive-distance',{distance:-.5});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(phases,['exit','locate']);
  assert.equal(robot.job?.displacement,-.4);
});

test('dock scan needs three distinct stationary matches of both cradle and room',t=>{
  const {store,revision}=fixture(t,false);
  const ranges=Array.from({length:360},(_,i)=>i<93?.25:i<181?2:null);
  store.set('dockScanReference',{revision,name:'Ladestation',ranges,yaw:0});
  const r=new Robot(store,false);
  const now=Date.now();
  const feed=(ms:number,moving=false,values=ranges)=>r.updateScan({ranges:values,yaw:0,observedAt:now+ms},moving,true,false);
  for(const ms of [-250,-220,-190])feed(ms,false,ranges.map(x=>x===2?null:x));
  assert.equal(r.dockDeparture,null);
  for(const ms of [-150,-150,-100])feed(ms);
  assert.equal(r.dockDeparture,null);
  feed(-50);
  assert.equal(r.dockDeparture,'scan');
  feed(0,true);
  assert.equal(r.dockDeparture,null);
});

for(const trigger of ['battery','idle'] as const){
  test(`automatic docking with only the ${trigger} trigger enabled`,async t=>{
    const robot=fixture(t,true);
    robot.simulatedBattery=15;
    robot.dockingTick(false,performance.now()+120_000);
    assert.equal(robot.job,null);
    robot.setDocking({...defaultDocking,lowBatteryEnabled:trigger==='battery',idleEnabled:trigger==='idle',idleMinutes:1});
    const now=performance.now()+120_000;
    robot.dockingTick(true,now);
    assert.equal(robot.job,null);
    robot.dockingTick(false,now+61_000);
    const job=robot.job!;
    assert.equal(job.action,'dock');
    for(let i=0;i<100&&job.status==='running';i++)await delay(35);
    assert.equal(job.status,'completed');
    assert.equal(job.route?.points.at(-2)?.x,.7);
    assert.deepEqual(robot.pose,{x:1,y:0,heading:0});
    assert.equal(robot.state().telemetry.charging,true);
  });
}

test('docking retries after a load drop and verifies real contact with LiDAR parked', {timeout:20_000},async t=>{
  const robot=fixture(t,false);
  const contact=t.mock.fn();
  robot.on('dock-contact',contact);
  const legs:{target:Pose;straight:boolean}[]=[];
  let parked=false,probes=0;
  robot.parkDockLidar=()=>{parked=true;probes++;};
  robot.prepareDock=async()=>{parked=false;};
  const timer=setInterval(()=>{
    // Both approaches have a falling current and rising voltage. Only
    // the second supplies energy when the LiDAR is parked.
    const atEnd=legs.length===2||legs.length===4;
    const current=atEnd?(parked&&legs.length===4?-.03:.12):.62;
    robot.updatePower({voltage:atEnd?12:11.7,current,observedAt:Date.now()},false,false,parked);
  },100);
  t.after(()=>clearInterval(timer));
  robot.hardwareNavigation=async(_map,path,_signal,_align,_failure,straight=false)=>{
    const target=path.at(-1)!;
    legs.push({target,straight});
    robot.pose=target;
    return .3;
  };
  robot.command('dock',{name:'Ladestation',revision:robot.revision});
  const job=robot.job!;
  while(legs.length<4&&job.status==='running')await delay(100);
  assert.equal(job.status,'running');
  assert.deepEqual(legs.map(({target,straight})=>[target.x,target.heading,straight]),[
    [.7,0,false],[1,0,true],[.7,0,true],[1,0,true]
  ]);
  while(job.status==='running')await delay(100);
  assert.equal(job.status,'completed');
  assert.equal(robot.state().telemetry.charging,true);
  assert.equal(contact.mock.callCount(),1);
  assert.ok(probes>=2);
});

for(const localized of [false,true]){
  test(`navigation from confirmed charging requires post-undock localization (${localized})`,async t=>{
    const robot=fixture(t,false);
    robot.pose=localized?null:{x:2,y:2,heading:0};
    const now=Date.now();
    const interval=Math.ceil(robot.chargingSettings.confirmSeconds*1000/10);
    for(let i=10;i>=0;i--)robot.updatePower({voltage:12,current:-.3,observedAt:now-i*interval});
    assert.equal(robot.state().telemetry.charging,true);

    const phases:string[]=[];
    const departurePose={x:.6,y:0,heading:Math.PI};
    robot.hardwareUndock=async()=>{
      phases.push('undock');
      return {distance:.4,angle:Math.PI};
    };
    robot.prepareDock=async()=>{
      assert.equal(robot.pose,null);
      phases.push('localize');
      if(localized)robot.pose=departurePose;
    };
    robot.hardwareNavigation=async()=>{
      phases.push('navigate');
      return .8;
    };
    robot.command('navigate-point',{revision:robot.revision,x:-.2,y:0});
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(phases,localized?['undock','localize','navigate']:['undock','localize']);
    assert.equal(robot.job?.status,localized?'completed':'localization required');
    if(localized)assert.deepEqual(robot.job?.route?.points[0],departurePose);
  });
}

for(const blocked of [false,true]){
  test(`automatic docking selects the nearest reachable station (nearest blocked: ${blocked})`,async t=>{
    const robot=fixture(t,true);
    const origin=robot.pose!;
    robot.pose={x:.2,y:.5,heading:Math.PI};
    robot.command('remember-position',{name:'Nah',revision:robot.revision,dock:robot.pose});
    if(blocked){
      const map=robot.store.revision(robot.revision!);
      robot.editMap(map,map.grid,[...map.annotations,{kind:'keep-out',name:'Sperre',vertices:[
        {x:.15,y:.45},{x:.25,y:.45},{x:.25,y:.55},{x:.15,y:.55}
      ]}]);
    }
    robot.pose=origin;
    robot.simulatedBattery=15;
    robot.setDocking({...defaultDocking,lowBatteryEnabled:true});
    robot.dockingTick(false);
    const job=robot.job!;
    for(let i=0;i<100&&job.status==='running';i++)await delay(35);
    assert.equal(job.status,'completed',job.detail);
    assert.equal(job.route?.points.at(-1)?.x,blocked?1:.2);
  });
}

test('confirmed dock request waits without moving and starts when a route opens',{timeout:10_000},async t=>{
  const robot=fixture(t,true);
  const start={...robot.pose!};
  const preview=robot.previewNavigation.bind(robot);
  let blocked=true;
  t.mock.method(robot,'previewNavigation',(body:unknown)=>{
    if(blocked)throw Error('Kein erreichbarer Weg zum Ziel');
    return preview(body);
  });
  robot.command('navigate-to',{name:'Ladestation',revision:robot.revision,waitForRoute:true});
  const job=robot.job!;
  await delay(50);
  assert.equal(job.status,'running');
  assert.match(job.detail??'',/Warte auf einen freien Weg/);
  assert.deepEqual(robot.pose,start);
  blocked=false;
  while(job.status==='running')await delay(50);
  assert.equal(job.status,'completed',job.detail);
});

for(const ack of ['accepted','lost with contact','lost without contact'])
test(`recorded docking seats once on measured discharge: ${ack}`,async t=>{
  const robot=fixture(t,false);
  const {store}=robot;
  const {floor,grid}=store.revision(robot.revision!);
  const start={x:0,y:0,heading:0},tip={x:.5,y:0,heading:0};
  const map=store.saveDraft(floor,grid,[{
    kind:'dock',name:'Kontakt',approach:tip,finalApproach:true,
    recording:{start,trace:[{ms:0,pose:start},{ms:900,pose:tip}],steps:[{left:68,right:68,ms:900}]}
  }]);
  store.activate(floor,map.id);
  robot.select(floor);
  robot.pose=start;
  robot.hardwareNavigation=async()=>{throw Error('Unexpected retreat');};
  const power={voltage:12,current:.4,observedAt:Date.now()};
  robot.power=power;
  let runs=0;
  t.mock.method(robot as unknown as {dockPower:()=>Promise<typeof power|null>},'dockPower',
    async(_signal:AbortSignal,verify=false)=>verify&&(runs===1||ack==='lost without contact')?null:power);
  robot.replayDockRecording=async(_map,recording)=>{
    if(++runs===2){
      assert.deepEqual(recording.start,tip);
      assert.deepEqual(recording.trace.at(-1)?.pose,{...tip,x:.529});
      if(ack!=='accepted')throw Error('Motorbefehl nicht bestätigt.');
    }
    robot.pose=recording.trace.at(-1)!.pose;
    return runs===1?.5:.025;
  };
  robot.command('dock',{name:'Kontakt',revision:map.id});
  while(robot.job!.status==='running')await delay(10);
  assert.equal(robot.job!.status,ack==='lost without contact'?'blocked':'completed',robot.job!.detail);
  assert.equal(runs,2);
});

test('recorded docking corrects a missed start and returns for a fifth contact attempt', {timeout:10_000},async t=>{
  const robot=fixture(t,false);
  const {store}=robot;
  const {floor,grid}=store.revision(robot.revision!);
  const start={x:0,y:0,heading:0},tip={x:1,y:0,heading:0};
  const trace=[{ms:0,pose:start},{ms:900,pose:tip}];
  const map=store.saveDraft(floor,grid,[{
    kind:'dock',name:'Aufnahme',approach:tip,finalApproach:true,
    recording:{start,trace,steps:[{left:70,right:70,ms:900}]}
  }]);
  store.activate(floor,map.id);
  robot.select(floor);
  robot.pose={x:-.5,y:0,heading:0};
  const preview=robot.previewNavigation({revision:map.id,name:'Aufnahme'});
  assert.deepEqual(preview.points.at(-2),start);
  assert.deepEqual(preview.points.at(-1),tip);
  let arrivals=0,replays=0,retreats=0;
  const planner=robot as unknown as {navigationPath:(...args:unknown[])=>Pose[]};
  const plan=planner.navigationPath.bind(robot);
  const blockedReturn=new Error('Kein erreichbarer Weg zum Ziel');
  t.mock.method(planner,'navigationPath',(...args:unknown[])=>{
    if(replays===1&&arrivals===2)throw blockedReturn;
    return plan(...args);
  });
  t.mock.method(robot as unknown as {dockPower:(signal:AbortSignal,verify?:boolean)=>Promise<{voltage:number;current:number;observedAt:number}|null>},'dockPower',
    async(_signal:AbortSignal,verify=false)=>verify&&replays<5?null:{voltage:12,current:verify?-.3:.2,observedAt:Date.now()});
  robot.hardwareNavigation=async(_map,path,_signal,align,failure,_straight,_corner,exit,_contact,_footprint,_turn,precise)=>{
    if(exit){
      assert.equal(align,false);
      robot.pose=path.at(-1)!;
      retreats++;
      return .4;
    }
    assert.equal(align,true);
    assert.equal(precise,true);
    if(replays===1&&arrivals===2){
      assert.deepEqual(path,[]);
      assert.deepEqual(failure,{goal:start,error:blockedReturn});
    }else{
      assert.equal(failure,undefined);
      assert.deepEqual(path.at(-1),start);
    }
    robot.pose=++arrivals===1?{...start,x:.04,heading:.13}:start;
    return .1;
  };
  robot.replayDockRecording=async()=>{
    assert.equal(arrivals,replays+2);
    assert.deepEqual(robot.pose,start);
    replays++;
    robot.pose=tip;
    return .3;
  };
  robot.command('dock',{name:'Aufnahme',revision:map.id});
  const job=robot.job!;
  while(job.status==='running')await delay(50);
  assert.equal(job.status,'completed',job.detail);
  assert.equal(replays,5);
  assert.equal(retreats,4);
});

test('a station can be saved on a white centerline without authorizing a drive through insufficient clearance',async t=>{
  const robot=fixture(t,true);
  const map=robot.store.revision(robot.revision!);
  const cells=map.grid.cells.map((cell,index)=>Math.floor(index/map.grid.width)===31?-1:cell);
  robot.editMap(map,{...map.grid,cells},[]);
  robot.pose={x:1,y:.04,heading:0};
  robot.command('remember-position',{name:'Schmale Anfahrt',revision:robot.revision,dock:robot.pose});
  assert.equal(robot.store.revision(robot.revision!).annotations[0].kind,'dock');
  robot.command('dock',{});
  const job=robot.job!;
  await delay(20);
  assert.equal(job.status,'blocked');
  assert.equal(job.route,undefined);
});

test('ordinary navigation and docking fit a 26 cm corridor in either orientation',()=>{
  for(const vertical of [false,true]){
    const grid={width:51,height:51,resolution:.02,origin:{x:-.51,y:-.51},
      cells:Array.from({length:51*51},(_,i)=>{
        const lane=vertical?i%51:Math.floor(i/51);
        return lane>=19&&lane<=31?0:100;
      })};
    const map={id:'test',floor:'Test',grid,annotations:[]};
    const target=vertical?{x:0,y:.30,heading:Math.PI/2}:{x:.30,y:0,heading:0};
    const from={x:0,y:0,heading:target.heading};
    assert.equal(dockSegmentFree(map,from,target),true);
    assert.equal(segmentFree(map,from,target),true);
    assert.deepEqual(corridor(map,from,target)?.at(-1),target);
    grid.cells[vertical?25*51+19:19*51+25]=100;
    assert.equal(dockSegmentFree(map,from,target),false);
    assert.equal(segmentFree(map,from,target),false);
  }
});
