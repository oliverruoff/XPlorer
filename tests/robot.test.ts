import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../software/server/app.ts';
import {demoGrid,route} from '../software/server/planning.ts';
import {manualWheelDuty} from '../software/drive-speed.ts';
import {driveRoute,scanObstruction} from '../software/server/navigation.ts';

const token='local-testing-token';

test('manual velocity curves mirror each other in both travel directions and preserve legacy PWM',()=>{
  assert.deepEqual(manualWheelDuty(0,.55,'slow'),[-132,132]);
  assert.deepEqual(manualWheelDuty(0,-.55,'slow'),[132,-132]);
  assert.deepEqual(manualWheelDuty(.12,0,'slow'),[108,108]);
  assert.deepEqual(manualWheelDuty(.12,.55,'slow'),[78,108]);
  assert.deepEqual(manualWheelDuty(.12,-.55,'slow'),[108,78]);
  assert.deepEqual(manualWheelDuty(-.1,.55,'slow'),[-78,-108]);
  assert.deepEqual(manualWheelDuty(-.1,-.55,'slow'),[-108,-78]);
  assert.deepEqual(manualWheelDuty(.12,.55,'slow',true),[116,112]);
  assert.deepEqual(manualWheelDuty(-.1,.55,'slow',true),[-116,-112]);
  assert.deepEqual(manualWheelDuty(0,0,'slow'),[0,0]);
});

test('LiDAR distinguishes nearby side clearance, obstacles and absent coverage',()=>{
  const clear=Array.from({length:360},()=>2 as number|null);
  const scan=(ranges:(number|null)[])=>({ranges,yaw:0,observedAt:100});
  const side=[...clear];
  side[220]=.26;
  assert.equal(scanObstruction(scan(side),null),null);
  const ahead=[...clear];
  ahead[180]=.17;
  assert.match(scanObstruction(scan(ahead),null)??'',/Hindernis/);
  assert.match(scanObstruction(scan(clear.map(()=>null)),null)??'',/sichtbar/);
});

test('body-fixed LiDAR echo mask still detects an obstacle along the same ray',()=>{
  const ranges=Array.from({length:360},()=>2);
  const scan={yaw:-1.53589,ranges,observedAt:100};
  ranges[296]=.09;
  assert.equal(scanObstruction(scan,null),null);
  assert.equal(scanObstruction(scan,.6),null);
  ranges[296]=.17;
  assert.match(scanObstruction(scan,null)??'',/17 cm/);
  ranges[296]=2;
  ranges[306]=.09;
  assert.equal(scanObstruction(scan,null),null);
});

test('a recovered position replans to the original goal before resuming drive',async()=>{
  const start={x:0,y:0,heading:0},fix={...start,x:.2},goal={...start,x:1};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const controller=new AbortController();
  let reading=0,replanned=false,moved=false;
  await assert.rejects(driveRoute(map,start,[goal],controller.signal,{
    async read(){
      const observedAt=++reading;
      assert.ok(reading<30);
      return {pose:reading===1?start:fix,jumps:reading===1?0:1,
        scan:{ranges:Array(360).fill(2),yaw:0,observedAt},
        wheels:{left:0,right:0,observedAt,pose:{x:0,y:0,yaw:0,track:.18,calibrated:true,segment:'test'}}};
    },
    route(points){
      assert.deepEqual(points[0],fix);
      assert.equal(points.at(-1)?.x,goal.x);
      assert.equal(points.at(-1)?.y,goal.y);
      replanned=true;
    },
    drive(left,right){
      if(left||right){
        assert.ok(replanned);
        moved=true;
        controller.abort();
      }
    },
    pose(){}
  },false),{name:'AbortError'});
  assert.ok(moved);
});

test('navigation waits through a transient obstruction and resumes after two new clear scans',async()=>{
  const start={x:0,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const controller=new AbortController();
  let reading=0,movedAt=0;
  await assert.rejects(driveRoute(map,start,[{...start,x:1}],controller.signal,{
    async read() {
      reading++;
      const observedAt=Math.min(reading,3)+(reading>=5?1:0);
      const ranges=Array.from({length:360},()=>2);
      if(reading<=2) ranges[180]=.17;
      return {scan:{ranges,yaw:0,observedAt},wheels:{left:0,right:0,observedAt,
        pose:{x:0,y:0,yaw:0,track:.18,calibrated:true,segment:'test'}}};
    },
    drive(left,right) {
      if(left||right) {
        movedAt=reading;
        controller.abort();
      }
    },
    pose() {}
  },false),{name:'AbortError'});
  assert.equal(movedAt,5);
});

test('a forward stall tries every drive profile without reversing into an obstacle',async()=>{
  const start={x:0,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const requested=new Set<number>();
  let finalDuty=-1;
  await assert.rejects(driveRoute(map,start,[{...start,x:.7}],AbortSignal.timeout(4500),{
    async read() {
      const observedAt=Date.now();
      const ranges=Array.from({length:360},()=>2);
      ranges[0]=.19;
      return {scan:{ranges,yaw:0,observedAt},
        wheels:{left:0,right:0,observedAt,pose:{...start,yaw:0,track:.18,calibrated:true,segment:'test'}}};
    },
    drive(left,right) {
      assert.equal(left,right);
      assert.ok(left>=0);
      if(left>0) requested.add(left);
      finalDuty=left;
    },
    pose() {}
  },false),/maximaler Leistung; Rückweg nicht sicher frei/);
  assert.deepEqual([...requested],[108,144,180]);
  assert.equal(finalDuty,0);
});

test('near an obstacle the long leg starts at normal duty and accelerates once clear',async()=>{
  const start={x:0,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const controller=new AbortController();
  const commands=new Set<number>();
  await assert.rejects(driveRoute(map,start,[{...start,x:1}],controller.signal,{
    async read() {
      const observedAt=Date.now();
      const x=commands.has(144)?.02:0;
      const ranges=Array.from({length:360},()=>2);
      if(!x)ranges[90]=.33;
      return {scan:{ranges,yaw:0,observedAt},
        wheels:{left:0,right:0,observedAt,pose:{...start,x,yaw:0,track:.18,calibrated:true,segment:'test'}}};
    },
    drive(left) {
      commands.add(left);
      if(left===180) controller.abort();
    },
    pose() {}
  },false),{name:'AbortError'});
  assert.deepEqual([...commands],[144,180,0]);
});

test('only fresh fusion sustains cruise past the wheel-only slowdown on an open leg',async()=>{
  const start={x:-1,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  for(const fused of [false,true]){
    const controller=new AbortController();
    const commands:number[]=[];
    await assert.rejects(driveRoute(map,start,[{...start,x:1}],controller.signal,{
      async read(){
        const observedAt=Date.now(),pose={...start,x:start.x+commands.length*.02};
        return {pose,fused,scan:{ranges:Array(360).fill(4),yaw:0,observedAt},
          wheels:{left:0,right:0,observedAt,pose:{...pose,yaw:0,track:.18,calibrated:true,segment:'test'}}};
      },
      drive(left,right){
        if(!left&&!right)return;
        commands.push(left);
        if(commands.length===40)controller.abort();
      },pose(){}
    },false),{name:'AbortError'});
    assert.equal(commands.at(-1),fused?180:144);
  }
});

test('a moving robot keeps driving through a small heading error in a clear corridor',async()=>{
  const start={x:0,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const controller=new AbortController();
  let forwardCommands=0;
  await assert.rejects(driveRoute(map,start,[{...start,x:1}],controller.signal,{
    async read() {
      const observedAt=Date.now();
      const pose={x:forwardCommands?.03:0,y:0,yaw:forwardCommands?.26:0,track:.18,calibrated:true,segment:'test'};
      return {scan:{ranges:Array.from({length:360},()=>2),yaw:0,observedAt},
        wheels:{left:0,right:0,observedAt,pose}};
    },
    drive(left,right) {
      if(!left&&!right)return;
      if(!forwardCommands)assert.deepEqual([left,right],[180,180]);
      else assert.deepEqual([left,right],[180,144]); // roll through a rightward correction
      if(++forwardCommands===2) controller.abort();
    },
    pose() {}
  },false),{name:'AbortError'});
  assert.equal(forwardCommands,2);
});

test('a forward stall backs up once and retries with the fast profile',async()=>{
  const start={x:0,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  let x=0,duty=0,reversing=false,firstRetryDuty=0,furthestBack=0;
  await driveRoute(map,start,[{...start,x:.25}],AbortSignal.timeout(8000),{
    async read() {
      if(duty<0) x-=.012;
      if(duty>0&&reversing) x+=.012;
      furthestBack=Math.min(furthestBack,x);
      const observedAt=Date.now();
      return {scan:{ranges:Array.from({length:360},()=>2),yaw:0,observedAt},
        wheels:{left:0,right:0,observedAt,pose:{...start,x,yaw:0,track:.18,calibrated:true,segment:'test'}}};
    },
    drive(left,right) {
      assert.equal(left,right);
      if(left<0) reversing=true;
      if(left>0&&reversing&&!firstRetryDuty) firstRetryDuty=left;
      duty=left;
    },
    pose() {}
  },false);
  assert.ok(furthestBack<=-.15&&furthestBack>=-.20);
  assert.equal(firstRetryDuty,180);
  assert.equal(duty,0);
});

test('a persistent near obstacle triggers a checked retreat without a fast retry',async()=>{
  const start={x:0,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  let x=0,duty=0,retreated=false,firstForwardDuty=0;
  await driveRoute(map,start,[{...start,x:.12}],AbortSignal.timeout(7000),{
    async read() {
      x+=Math.sign(duty)*.02;
      const observedAt=Date.now();
      const ranges=Array.from({length:360},()=>2);
      if(!retreated) ranges[180]=.12;
      return {scan:{ranges,yaw:0,observedAt},
        wheels:{left:0,right:0,observedAt,pose:{...start,x,yaw:0,track:.18,calibrated:true,segment:'test'}}};
    },
    drive(left,right) {
      assert.equal(left,right);
      if(left<0) retreated=true;
      if(left>0&&!firstForwardDuty) firstForwardDuty=left;
      duty=left;
    },
    pose() {}
  },false);
  assert.ok(retreated);
  assert.equal(firstForwardDuty,108);
  assert.equal(duty,0);
});

test('a stalled pivot tries a clear forward step before reversing',async()=>{
  const start={x:0,y:0,heading:.32};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const controller=new AbortController();
  let pivoted=false,forwardDuty=0;
  await assert.rejects(driveRoute(map,start,[{...start,x:1}],controller.signal,{
    async read() {
      const observedAt=Date.now();
      return {scan:{ranges:Array.from({length:360},()=>2),yaw:0,observedAt},
        wheels:{left:0,right:0,observedAt,pose:{...start,yaw:0,track:.18,calibrated:true,segment:'test'}}};
    },
    drive(left,right) {
      if(left*right<0) pivoted=true;
      assert.ok(left!==right||left>=0);
      if(left===right&&left>0) {
        forwardDuty=left;
        controller.abort();
      }
    },
    pose() {}
  },false),{name:'AbortError'});
  assert.ok(pivoted);
  assert.equal(forwardDuty,144);
});

test('a drifting optional retreat stops and rechecks the forward route',async()=>{
  const start={x:0,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const controller=new AbortController();
  let retreated=false,stopped=false,resumed=false;
  await assert.rejects(driveRoute(map,start,[{...start,x:1}],controller.signal,{
    async read() {
      const observedAt=Date.now();
      const ranges=Array.from({length:360},()=>2);
      if(!retreated) ranges[180]=.12;
      const pose={...start,yaw:retreated?.13:0,track:.18,calibrated:true,segment:'test'};
      return {scan:{ranges,yaw:0,observedAt},wheels:{left:0,right:0,observedAt,pose}};
    },
    drive(left,right) {
      assert.equal(left,right);
      if(left<0) retreated=true;
      if(retreated&&left===0) stopped=true;
      if(left>0) {
        resumed=stopped;
        controller.abort();
      }
    },
    pose() {}
  },false),{name:'AbortError'});
  assert.ok(resumed);
});

test('a live map detour waits for three distinct scans and a persistent blockage',async()=>{
  const start={x:0,y:0,heading:0};
  const map={id:'map',floor:'Ground Floor',grid:demoGrid(),annotations:[]};
  const controller=new AbortController();
  let reading=0,replannedAt=0;
  await assert.rejects(driveRoute(map,start,[{...start,x:1}],controller.signal,{
    async read() {
      reading++;
      const observedAt=reading<5?1:reading<10?2:3;
      const ranges=Array.from({length:360},()=>2);
      ranges[180]=.5;
      return {scan:{ranges,yaw:0,observedAt},
        wheels:{left:0,right:0,observedAt,pose:{...start,yaw:0,track:.18,calibrated:true,segment:'test'}}};
    },
    drive(left,right) {
      if(!replannedAt) assert.deepEqual([left,right],[0,0]);
    },
    pose() {},
    route() {
      replannedAt=reading;
      controller.abort();
    }
  },false),{name:'AbortError'});
  assert.equal(replannedAt,10);
});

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
    const readName=async()=> (await app.inject({url:'/api/state',headers:{cookie}})).json().robotName;
    assert.equal(await readName(),'XPlorer');
    await ok('robot-name',{name:'  Luna  '});
    assert.equal((await request('robot-name',{name:'  '})).statusCode,400);
    assert.equal((await request('robot-name',{name:'x'.repeat(33)})).statusCode,400);
    assert.equal(await readName(),'Luna');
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
    const settings=await ok('companion',{personality:'Quiet',greeting:false,lowBattery:20});
    assert.equal(settings.motionDistanceCm,40);
    await ok('companion',{...settings,motionDistanceCm:55});
    assert.equal((await ok('companion')).motionDistanceCm,55);
    assert.equal((await request('companion',{...settings,motionDistanceCm:10})).statusCode,400);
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

test('click navigation uses the active revision and Pi deletion requires dashboard approval',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-navigation-'));
  const {app,robot}=await createApp({directory,token,openDashboard:true,simulated:true,provider:'simulator'});
  const post=async(path:string,payload:object)=>{
    const result=await app.inject({method:'POST',url:'/api/'+path,payload});
    assert.equal(result.statusCode,200,result.body);
    return result.json();
  };
  try {
    const map=robot.store.saveDraft('Ground Floor',demoGrid());
    await post('map/activate',{floor:map.floor,id:map.id});
    await post('command/relocalize',{floor:map.floor});
    await post('mode',{mode:'autonomous'});
    const created=await post('command/create-poi',{name:'Entrance',center:{x:.2,y:.2}});
    const preview=await post('map/navigation-preview',{revision:created.revision,x:.2,y:.2});
    assert.deepEqual(preview.points.at(-1),{x:.2,y:.2,heading:0});
    assert.notEqual(robot.job?.action,'navigate-point');
    const stale=await app.inject({method:'POST',url:'/api/command/navigate-point',payload:{revision:map.id,x:.2,y:.2}});
    assert.equal(stale.statusCode,409);
    const job=await post('command/navigate-point',{revision:created.revision,x:.2,y:.2});
    assert.equal((await post('navigation/control',{id:job.id,action:'pause'})).status,'paused');
    const pausedAt=robot.pose;
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.deepEqual(robot.pose,pausedAt);
    assert.equal((await post('navigation/control',{id:job.id,action:'resume'})).status,'running');
    await testJob(job.id);
    assert.deepEqual(robot.pose,{x:.2,y:.2,heading:0});
    const cancelled=await post('command/navigate-point',{revision:created.revision,x:.6,y:.2});
    await post('navigation/control',{id:cancelled.id,action:'pause'});
    assert.equal((await post('navigation/control',{id:cancelled.id,action:'cancel'})).status,'cancelled');
    const pending=await post('command/delete-poi',{name:'entrance'});
    assert.equal(pending.status,'confirmation required');
    const before=await post('command/get-map',{at:{x:.2,y:.2}});
    assert.equal(before.query.occupancy,'free');
    assert.equal(before.annotations[0].name,'Entrance');
    await post('map/poi-deletion',{id:pending.id,approve:true});
    assert.deepEqual((await post('command/get-map',{})).annotations,[]);
  } finally {await app.close();rmSync(directory,{recursive:true,force:true});}

  async function testJob(id:string) {
    for(let i=0;i<60&&robot.jobs.get(id)?.status==='running';i++) await new Promise(resolve=>setTimeout(resolve,35));
    assert.equal(robot.jobs.get(id)?.status,'completed');
  }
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
    for (const [voltage,battery] of [[9,0],[11.25,35],[12.6,100],[13,100]]) {
      robot.power={voltage,current:0,observedAt:Date.now()};
      assert.equal(robot.state().telemetry.battery,battery);
    }
    robot.power={voltage:11.25,current:0,observedAt:Date.now()-2000};
    assert.equal(robot.state().telemetry.battery,null);
  } finally {await app.close();rmSync(directory,{recursive:true,force:true});}
});
