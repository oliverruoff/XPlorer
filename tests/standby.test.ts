import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../software/server/app.ts';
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
