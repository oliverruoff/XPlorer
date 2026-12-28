import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../software/server/app.ts';
import {Media} from '../software/server/media.ts';
import {Standby,defaults,idleSettings} from '../software/server/standby.ts';

test('both idle deadlines count from last use; busy work wakes and resets them',()=>{
  const changes:string[]=[];
  const s=new Standby(defaults,m=>changes.push(m));
  s.set('active',0);
  s.tick(false,119999);
  assert.deepEqual(changes,[]);
  s.tick(false,120000);
  s.tick(false,599999);
  assert.deepEqual(changes,['standby']);
  s.tick(false,600000);
  s.tick(true,601000);
  s.tick(true,900000);
  s.tick(false,1019999);
  assert.deepEqual(changes,['standby','deep','active']);
});

test('manual modes work with automatic standby disabled; invalid deadlines rejected',()=>{
  const s=new Standby({...defaults,enabled:false},()=>{});
  s.tick(false,s.since+3600000);
  assert.equal(s.mode,'active');
  s.set('deep');
  s.tick(false,s.since+3600000);
  assert.equal(s.mode,'deep');
  s.tick(true);
  assert.equal(s.mode,'active');
  assert.throws(()=>idleSettings.parse({...defaults,deep:2}));
});

test('individual automatic modes can be skipped',()=>{
  const deepOnly=new Standby(idleSettings.parse({...defaults,autoStandby:false,deep:1}),()=>{});
  deepOnly.set('active',0);
  deepOnly.tick(false,60_000);
  assert.equal(deepOnly.mode,'deep');
  const standbyOnly=new Standby({...defaults,autoDeep:false},()=>{});
  standbyOnly.set('active',0);
  standbyOnly.tick(false,600_000);
  assert.equal(standbyOnly.mode,'standby');
  standbyOnly.set('deep',600_000);
  standbyOnly.tick(false,600_001);
  assert.equal(standbyOnly.mode,'deep');
});

test('standby and LiDAR load changes do not replay the charging sound',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'standby-dock-'));
  const sound=t.mock.method(Media.prototype,'sound',async()=>({status:'completed',mood:'relieve'}));
  const {app,robot}=await createApp({directory,token:'',openDashboard:true,simulated:false,provider:'off'});
  t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});});
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const sample=(switching=false,moving=false)=>{
    now+=200;
    robot.updatePower({voltage:12.34,current:-.35,observedAt:now},moving,switching);
  };
  for(let i=0;i<10;i++)sample();
  assert.equal(robot.state().telemetry.charging,true);
  assert.equal(sound.mock.callCount(),1);
  for(let cycle=0;cycle<3;cycle++){
    // Power measurements are ignored for 5 s after a change of load.
    for(let i=0;i<40;i++){
      sample(i<25);
      assert.equal(robot.state().telemetry.charging,true);
      assert.equal(robot.dockDeparture,'contact');
    }
  }
  robot.setCharging({...robot.chargingSettings,confirmSeconds:2});
  robot.updatePower(null);
  assert.equal(robot.state().telemetry.charging,null);
  for(let i=0;i<12;i++)sample();
  assert.equal(sound.mock.callCount(),1);
  sample(false,true);
  assert.equal(robot.state().telemetry.charging,false);
  for(let i=0;i<10;i++)sample();
  assert.equal(robot.state().telemetry.charging,false);
  sample();
  assert.equal(robot.state().telemetry.charging,true);
  assert.deepEqual(sound.mock.calls.map(call=>call.arguments[0]),['relieve','relieve']);
});

test('reading the dashboard leaves deep standby intact, user commands wake the robot',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'standby-'));
  const {app}=await createApp({directory,token:'',openDashboard:true,simulated:false,provider:'off'});
  t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});});
  const mode=async()=> (await app.inject('/api/state')).json().energy.mode;
  const sleep=await app.inject({method:'POST',url:'/api/energy',payload:{mode:'deep'}});
  assert.equal(sleep.statusCode,200);
  assert.equal(sleep.json().driveReady,false);
  await app.inject('/api/battery-voltage');
  await app.inject({method:'POST',url:'/api/media/list-media',payload:{}});
  await app.inject({method:'POST',url:'/api/map/navigation-preview',payload:{revision:'map',x:1,y:1}});
  const settings=await app.inject({method:'POST',url:'/api/energy/settings',payload:{...defaults,autoStandby:false,lidarSeconds:30}});
  assert.equal(settings.statusCode,200);
  assert.equal(settings.json().energy.settings.autoStandby,false);
  assert.equal(settings.json().energy.settings.lidarSeconds,30);
  assert.equal(await mode(),'deep');
  await app.inject({method:'POST',url:'/api/stop',payload:{}});
  assert.equal(await mode(),'active');
});

test('late dock confirmation resumes the microphone after automatic deep sleep only',()=>{
  const changes:string[]=[];
  const standby=new Standby({...defaults,autoStandby:false},mode=>changes.push(mode));
  standby.set('active',0);
  standby.tick(false,600000);
  standby.tick(false,601000,true);
  standby.tick(false,602000,false);
  standby.tick(false,700000,false);
  standby.set('deep',701000);
  standby.tick(false,702000,true);
  assert.deepEqual(changes,['deep','active','deep']);
});

test('scheduled dock work briefly uses light standby without restarting the microphone',()=>{
  const changes:string[]=[];
  const standby=new Standby(defaults,mode=>changes.push(mode));
  standby.set('active',0);
  standby.tick(false,600000);
  assert.ok(standby.automaticDeep);
  standby.tick(false,2700000,false,true);
  assert.ok(standby.scheduled);
  standby.tick(true,2701000,false,true);
  assert.equal(standby.mode,'standby');
  standby.tick(false,2702000,false,false);
  assert.equal(standby.mode,'deep');
  assert.equal(standby.scheduled,false);
  standby.set('deep');
  standby.tick(false,5400000,false,true);
  assert.deepEqual(changes,['deep','standby','deep']);
});
