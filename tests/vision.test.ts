import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmedPerson,FollowMotion,type Box} from '../software/server/vision.ts';
import {reflex} from '../software/server/pet.ts';
import type {WheelSample,ImuSample} from '../software/server/hardware.ts';
import type {Revision} from '../software/server/schema.ts';

const person={label:'person',score:.8,x:.5,y:.55,w:.28,h:.54};
const pose={x:0,y:0,heading:0};
const map=():Revision=>({id:'m',floor:'EG',annotations:[],grid:{cells:Array(1600).fill(0),origin:{x:-1,y:-1},width:40,height:40,resolution:.05}});
const wheels={velocityMode:true,pose:{x:0,y:0,yaw:0,segment:'a'}} as WheelSample;
const scan=()=>({yaw:0,ranges:Array(360).fill(2),observedAt:Date.now()});
function tracker(target:Box=person,grid=map(),at=Date.now()-50){
  return new FollowMotion({at:at-200,boxes:[target]},{at,boxes:[target]},wheels,grid,()=>pose);
}
const tick=(tracker:FollowMotion,lidar=scan(),w=wheels,now=performance.now())=>tracker.update(w,{} as ImuSample,lidar,now);
test('two matching observations required and only an explicit request activates tracking',()=>{
  assert.equal(reflex('Bitte folge mir!'),'follow-person');
  assert.equal(reflex('Folge mir nicht'),undefined);
  const a={at:1,boxes:[person]};
  assert.ok(confirmedPerson(a,{at:201,boxes:[{...person,x:.53}]}));
  assert.ok(!confirmedPerson(a,{at:201,boxes:[{...person,label:'dog'}]}));
  assert.throws(()=>tracker({...person,score:.48}));
  assert.throws(()=>tracker({...person,label:'cat'}));
});
test('target loss, ambiguity and jumps latch a stop even if a new person appears',()=>{
  for(const boxes of [[],[person,person],[{...person,x:.95}],[{...person,score:.46}]]){
    const t=tracker();
    t.observe({at:Date.now(),boxes});
    t.observe({at:Date.now()+1,boxes:[person]});
    assert.match(tick(t).result!.detail,/eindeutig/);
  }
  assert.match(tick(tracker(person,map(),Date.now()-500)).result!.detail,/veraltet/);
});
test('follow steers toward the target and holds a standoff with fresh LiDAR',()=>{
  assert.deepEqual(tick(tracker()).duty,[82,82]);
  assert.deepEqual(tick(tracker({...person,x:.23})).duty,[-82,82]);
  assert.deepEqual(tick(tracker({...person,x:.78})).duty,[82,-82]);
  const s=scan();
  s.ranges[180]=.96;
  assert.deepEqual(tick(tracker(),s).duty,[0,0]);
  s.ranges[180]=.21;
  assert.throws(()=>tick(tracker(),s),/Hindernis/);
  assert.throws(()=>tick(tracker(),{...scan(),observedAt:Date.now()-400}),/Sensordaten/);
  assert.throws(()=>tick(tracker(),{...scan(),ranges:Array(360).fill(null)}),/sichtbar/);
});
test('follow cannot cross a keep-out, travel over a metre or continue after ten seconds',()=>{
  const m=map();
  m.annotations.push({kind:'keep-out',name:'Treppe',vertices:[{x:.25,y:-.5},{x:.5,y:-.5},{x:.5,y:.5},{x:.25,y:.5}]});
  assert.throws(()=>tick(tracker(person,m)),/gesperrt/);
  assert.ok(tick(tracker(),scan(),{...wheels,pose:{...wheels.pose!,x:1}}).result);
  assert.ok(tick(tracker(),scan(),wheels,performance.now()+11_000).result);
});
