import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../software/server/app.ts';
import {demoGrid,route} from '../software/server/planning.ts';

const token='local-testing-token';

test('LAN flow covers map revisions, motion ownership and provider failure',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-test-'));
  const {app,robot}=await createApp({directory,token,simulated:true,provider:'simulator'});
  try {
    assert.equal((await app.inject('/api/state')).statusCode,401);
    const login=await app.inject({method:'POST',url:'/api/login',payload:{token}});
    const cookie=String(login.headers['set-cookie']).split(';')[0];
    const request=(path:string,payload?:unknown)=>app.inject({method:payload===undefined?'GET':'POST',url:'/api/'+path,headers:{cookie},payload:payload as object});
    async function ok(path:string,payload?:unknown) {
      const result=await request(path,payload);
      assert.ok(result.statusCode<300,result.body);
      return result.json();
    }
    assert.equal((await app.inject({url:'/api/state',headers:{cookie,origin:'http://other.local'}})).statusCode,403);
    assert.equal((await request('command/drive-distance',{distance:3})).statusCode,400);
    assert.equal((await request('command/map-activate',{})).statusCode,400);
    await ok('map/start',{floor:'Ground Floor'});
    const draft=await ok('map/save',{});
    assert.equal((await ok('floors'))[0].active,null);
    const annotated=await ok('map/edit',{id:draft.id,annotations:[{kind:'poi',name:'Couch',center:{x:.5,y:.3},radius:.15}]});
    assert.notEqual(draft.id,annotated.id);
    await ok('map/activate',{floor:'Ground Floor',id:annotated.id});
    await ok('map/start',{floor:'Ground Floor'});
    await ok('mode',{mode:'remote'});
    assert.equal((await ok('floors'))[0].active,annotated.id);
    await ok('command/relocalize',{floor:'Ground Floor'});
    assert.equal(robot.state().confidence,'verified');
    robot.drive('one',.1,0);
    assert.throws(()=>robot.drive('two',.1,0),/lease/);
    robot.tick(performance.now()+300);
    assert.equal(robot.state().lease,false);
    robot.drive('two',.1,0);
    robot.release('one');
    assert.equal(robot.state().lease,true);
    robot.release('two');
    await ok('mode',{mode:'autonomous'});
    const movement=await ok('command/drive-distance',{distance:.7});
    assert.equal(movement.status,'running');
    robot.setProvider(false);
    assert.equal((await ok('job/'+movement.id)).status,'cancelled');
    assert.equal(robot.mode,'remote');
    robot.setProvider(true);
    assert.equal(robot.mode,'remote');
    await ok('mode',{mode:'autonomous'});
    const job=await ok('command/navigate-to',{name:'Couch'});
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Job timeout')),3000);
      const listen=()=>{if(robot.jobs.get(job.id)?.status!=='running'){clearTimeout(timer);robot.off('change',listen);resolve();}};
      robot.on('change',listen);
      listen();
    });
    assert.equal((await ok('job/'+job.id)).status,'completed');
    await ok('companion',{personality:'Quiet',greeting:false,lowBattery:20});
    robot.simulatedBattery=15;
    robot.companionTick();
    assert.equal(robot.state().batteryHelp,true);
    robot.simulatedBattery=78;
    robot.companionTick();
    assert.equal(robot.state().batteryHelp,false);
    await ok('floors',{floor:'Upstairs'});
    await ok('map/start',{floor:'Upstairs'});
    const upstairs=await ok('map/save',{});
    await ok('map/activate',{floor:'Upstairs',id:upstairs.id});
    await ok('command/relocalize',{});
    assert.equal(robot.job?.status,'localization required');
    assert.equal(robot.pose,null);
    assert.equal((await request('voice/confirm',{})).statusCode,409);
    await ok('command/set-wake-word',{word:'Explorer'});
    await ok('voice/test',{});
    assert.equal((await ok('voice/confirm',{})).status,'confirmed');
  } finally {await app.close();rmSync(directory,{recursive:true,force:true});}
});

test('planner rejects unreachable points and inflated keep-out footprint',()=>{
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const start={x:0,y:0,heading:0};
  assert.ok(route(map,start,p=>p.x>1));
  assert.equal(route(map,start,p=>p.x>3),undefined);
  assert.equal(route({...map,annotations:[{kind:'keep-out',name:'Area',vertices:[{x:-.4,y:-.4},{x:.4,y:-.4},{x:.4,y:.4},{x:-.4,y:.4}]}]},start,()=>true),undefined);
});

test('hardware configuration cannot move or claim simulation telemetry',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-hardware-'));
  const {app,robot}=await createApp({directory,token,simulated:false,provider:'off'});
  try {
    assert.throws(()=>robot.setMode('autonomous'),/unavailable/);
    assert.throws(()=>robot.drive('user',.1,0),/unavailable/);
    assert.throws(()=>robot.startSetup('Ground Floor'),/unavailable/);
    const when=Date.now();
    const ranges=Array.from({length:360},(_,index)=>index===180?1.2:null);
    robot.scan={yaw:Math.PI/2,observedAt:when,ranges};
    assert.deepEqual(robot.command('get-lidar-scan',{}),{status:'completed',observedAt:when,frame:'laser',
      angleStartDegrees:-180,angleStepDegrees:1,laserYawDegrees:90,rangesMeters:ranges});
    robot.scan={...robot.scan,observedAt:when-2000};
    assert.match(JSON.stringify(robot.command('get-lidar-scan',{})),/unavailable/);
    assert.equal(robot.state().telemetry.observedAt,null);
    assert.equal(robot.state().telemetry.battery,null);
    for (const [voltage,battery] of [[9,0],[11.25,50],[12.6,100],[13,100]]) {
      robot.power={voltage,current:0,observedAt:Date.now()};
      assert.equal(robot.state().telemetry.battery,battery);
    }
    robot.power={voltage:11.25,current:0,observedAt:Date.now()-2000};
    assert.equal(robot.state().telemetry.battery,null);
  } finally {await app.close();rmSync(directory,{recursive:true,force:true});}
});
