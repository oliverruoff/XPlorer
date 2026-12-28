import test from 'node:test';
import assert from 'node:assert/strict';
import {activeHints,checkTripMap,chooseRoom,exitFault,searchVisit,waitTripJob,type SearchSteps} from '../software/server/people-search.ts';
import type {Revision} from '../software/server/schema.ts';
import type {Skills} from '../software/server/skills.ts';
import type {Robot} from '../software/server/robot.ts';

const pose=(x:number,y=0)=>({x,y,heading:0});
function fixture():Revision{
  return {id:'test',floor:'Erdgeschoss_v1',grid:{origin:{x:-2,y:-2},width:80,height:80,resolution:.05,cells:Array(6400).fill(0)},
    annotations:[{kind:'dock',name:'Station',approach:pose(0),finalApproach:true,recording:{start:pose(-.7),steps:[],trace:[]}},
      ...['Wohnzimmer','Flur','Büro','Esszimmer'].map((name,i)=>({name,kind:'room' as const,arrival:pose(-1,i*.3),
        vertices:[pose(-1.5,-1),pose(-.8,-1),pose(-.8,1)]}))]};
}
const scan=()=>({yaw:0,observedAt:1000,ranges:Array(360).fill(2)});
test('only mapped ground-floor rooms and explicit active sensors influence the visit',async()=>{
  const map=fixture();
  const lights=new Set(['light.eg_flur_licht','binary_sensor.og_occupancy']);
  assert.deepEqual(chooseRoom(map,lights),{name:'Flur',reason:'Licht an'});
  lights.add('binary_sensor.prasenzmelder_eg_buro_occupancy');
  assert.equal(chooseRoom(map,lights).name,'Büro');
  lights.add('binary_sensor.esszimmer_prasenzmelder');
  assert.equal(chooseRoom(map,lights,'Esszimmer').name,'Büro');
  const absent=await activeHints({invoke:async()=>{throw Error('offline');}} as unknown as Skills,new AbortController().signal);
  assert.equal(chooseRoom(map,absent).name,'Wohnzimmer');
  assert.equal(chooseRoom(map,absent,'Wohnzimmer').name,'Flur');
  assert.throws(()=>chooseRoom({...map,floor:'Obergeschoss'},lights),/Erdgeschoss/);
  map.annotations.shift();
  assert.throws(()=>chooseRoom(map,lights),/Station/);
});
test('fresh coverage required for reverse and pivot including obstacles beyond the normal stopping distance',()=>{
  const s=scan();
  assert.equal(exitFault(s,.4,1000),null);
  assert.ok(exitFault(s,.4,1301));
  s.ranges[18]=.53;
  assert.match(exitFault(s,.4,1100)!,/Hindernis/);
  s.ranges[18]=.2;
  s.ranges[180]=.23;
  assert.ok(exitFault(s,0,1100));
  s.ranges.fill(null);
  assert.ok(exitFault(s,.4,1100));
});
test('preflight requires a route back to the recorded start and respects keep-outs',()=>{
  const map=fixture();
  checkTripMap(map,'Wohnzimmer',scan());
  const d=map.annotations[0];
  if(d.kind!=='dock')throw Error();
  d.recording!.start=pose(1);
  map.annotations.push({kind:'keep-out',name:'Treppe',vertices:[pose(.5,-2),pose(.6,-2),pose(.6,2),pose(.5,2)]});
  assert.throws(()=>checkTripMap(map,'Wohnzimmer',scan()),/Rückweg/);
});
function visit(looks:(boolean|undefined)[]){
  const events:string[]=[];
  const steps:SearchSteps={report:()=>{},drive:async()=>{events.push('drive');},call:async()=>{events.push('call');},
    turn:async dir=>{events.push(dir);},look:async()=>{events.push('look');return looks.shift();},
    greet:async()=>{events.push('greet');},home:async()=>{events.push('home');}};
  return {events,steps};
}
test('empty room gets a call, a sweep in both directions and a return',async()=>{
  const {events,steps}=visit([false,false,false,false]);
  assert.equal(await searchVisit(steps,new AbortController().signal),false);
  assert.deepEqual(events,['drive','call','look','look-left','look','look-right','look','look-right','look','home']);
});
test('a sighting ends the sweep with a happy greeting, camera failure returns silently',async()=>{
  for(const found of [true,undefined]){
    const {events,steps}=visit([false,found]);
    assert.equal(await searchVisit(steps,new AbortController().signal),found);
    assert.deepEqual(events,['drive','call','look','look-left','look',...found?['greet']:[],'home']);
  }
});
test('stop or motion fault prevents every subsequent move including return',async()=>{
  for(const stop of [true,false]){
    const {events,steps}=visit([false]);
    const controller=new AbortController();
    steps.turn=async()=>{if(stop)controller.abort();else throw Error('blocked');};
    await assert.rejects(searchVisit(steps,controller.signal));
    assert.deepEqual(events,['drive','call','look']);
  }
});
test('deadline stops a still running job',async()=>{
  let stopped=false;
  const robot={job:{status:'running'},navigating:true,stop:()=>{stopped=true;}} as unknown as Robot;
  await assert.rejects(waitTripJob(robot,robot.job,AbortSignal.abort()));
  assert.ok(stopped);
});

test('only the confirmed lateral dock return is tolerated during departure',()=>{
  const s=scan();
  s.ranges[18]=.52;
  const guard={reference:{...structuredClone(s),revision:'test',name:'Station'},back:0,lateral:0,yaw:0};
  assert.ok(exitFault(s,.4,1000));
  assert.equal(exitFault(s,.4,1000,guard),null);
  s.ranges[18]=.45;
  assert.ok(exitFault(s,.4,1000,guard));
  s.ranges[18]=.52;
  s.ranges[0]=.36;
  guard.reference.ranges[0]=.36;
  assert.ok(exitFault(s,.4,1000,guard));
  assert.ok(exitFault(s,.4,1400,guard));
});
test('taught side raster exceptions require matching station and never clear unknown cells or keep-outs',()=>{
  const m=fixture(),d=m.annotations[0],s=scan();
  if(d.kind!=='dock')throw Error();
  d.recording!.trace.push({ms:0,pose:pose(-.075)});
  const id=42*80+38;
  m.grid.cells[id]=100;
  const guard={reference:{...s,revision:'test',name:'Station'},back:0,lateral:0,yaw:0};
  assert.throws(()=>checkTripMap(m,'Wohnzimmer',s));
  assert.doesNotThrow(()=>checkTripMap(m,'Wohnzimmer',s,guard));
  assert.equal(m.grid.cells[id],100);
  assert.throws(()=>checkTripMap(m,'Wohnzimmer',s,{...guard,reference:{...guard.reference,name:'Andere'}}));
  m.grid.cells[id]=-1;
  assert.throws(()=>checkTripMap(m,'Wohnzimmer',s,guard));
  m.grid.cells[id]=100;
  m.annotations.push({kind:'keep-out',name:'Verbot',vertices:[pose(-.18,.09),pose(-.22,.11),pose(-.19,.13)]});
  assert.throws(()=>checkTripMap(m,'Wohnzimmer',s,guard));
});

test('the measured station edge may shift by two laser bins but never into the body',()=>{
  const s={...scan(),yaw:-1.53589};
  s.ranges[137]=.21;
  const guard={reference:{...structuredClone(s),revision:'test',name:'Station'},back:0,lateral:0,yaw:0};
  s.ranges[137]=2;
  s.ranges[139]=.2;
  assert.equal(exitFault(s,.4,1000,guard),null);
  s.ranges[139]=.14;
  assert.ok(exitFault(s,.4,1000,guard));
  s.ranges[139]=2;
  s.ranges[268]=.2;
  assert.ok(exitFault(s,0,1000,{...guard,back:.4}));
});

test('left wall corner from the dock scan still requires clear lateral space',()=>{
  const s={...scan(),yaw:-1.53589};
  s.ranges[65]=.451;
  const guard={reference:{...structuredClone(s),revision:'test',name:'Station'},back:0,lateral:0,yaw:0};
  s.ranges[65]=2;
  s.ranges[67]=.43;
  assert.equal(exitFault(s,.4,1000,guard),null);
  s.ranges[67]=.40;
  assert.ok(exitFault(s,.4,1000,guard));
  s.ranges[67]=.43;
  assert.ok(exitFault(s,.4,1000,{...guard,lateral:-.02}));
});
