import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {confirmed,reviewPatch,minimumGap} from '../software/server/map-review.ts';
import {Store} from '../software/server/store.ts';
import {Robot} from '../software/server/robot.ts';
import type {Revision} from '../software/server/schema.ts';

const pose={x:1,y:3,heading:0};
const index=(x:number,y:number)=>y*60+x;
const room=():Revision=>({id:'lab',floor:'Lab',annotations:[],grid:{width:60,height:60,resolution:.1,origin:{x:0,y:0},cells:Array(3600).fill(0)}});
const shelf=[index(30,30),index(30,31),index(30,32),index(31,32)];
test('closed door stays temporary even with another entrance; wide cuts also rejected',()=>{
  const map=room();
  for(let y=0;y<60;y++)if((y<26||y>34)&&(y<8||y>17))map.grid.cells[index(30,y)]=100;
  const door=Array.from({length:9},(_,i)=>index(30,26+i));
  assert.equal(reviewPatch(map,door,[],[],pose),null);
  assert.equal(reviewPatch(map,[index(30,29),index(30,30),index(30,31)],[],[],pose),null);
  const wide=room();
  assert.equal(reviewPatch(wide,Array.from({length:60},(_,i)=>index(30,i)),[],[],pose),null);
});
test('protect arrivals and original walls, permit shelf and previously learned removal',()=>{
  const map=room();
  assert.ok(reviewPatch(map,shelf,[],[],pose));
  map.annotations.push({kind:'dock',name:'Dock',approach:{x:3.05,y:3.05,heading:0}});
  assert.equal(reviewPatch(map,shelf,[],[],pose),null);
  for(const id of shelf)map.grid.cells[id]=100;
  assert.equal(reviewPatch(map,[],shelf,[],pose),null);
  assert.ok(reviewPatch(map,[],shelf,shelf,pose));
});
test('requires two separated viewpoints and every proposed cell reconfirmed',()=>{
  const review={id:'a',first:0,x:2,y:3,added:shelf,cleared:[],status:'Zweitprüfung'};
  assert.ok(!confirmed(review,pose,shelf,[],minimumGap-1));
  assert.ok(!confirmed(review,{...pose,x:2},shelf,[],minimumGap));
  assert.ok(!confirmed(review,pose,shelf.slice(1),[],minimumGap));
  assert.ok(confirmed(review,pose,shelf,[],minimumGap));
});
for(const decision of ['accept','decline','stale','driving','deleted'])test('agent review: '+decision,async t=>{
  const dir=mkdtempSync(join(tmpdir(),'review-'));
  const store=new Store(dir);t.after(()=>{store.db.close();rmSync(dir,{recursive:true});});
  const robot=new Robot(store,false);store.createFloor('Lab');
  const base=store.saveDraft('Lab',room().grid);store.activate('Lab',base.id);robot.select('Lab');robot.pose=pose;
  const draft=store.lidarDraft(base.id,shelf,[])!;
  store.set('review:'+draft.id,{id:draft.id,first:Date.now()-minimumGap-1000,x:2,y:3,added:shelf,cleared:[],status:'Zweitprüfung'});
  const layer={revision:base.id,moving:[],recent:[],stable:[...shelf],cleared:[]};
  robot.overlay=()=>layer;
  let busy=false,calls=0;
  robot.reviewMap=async data=>{
    calls++;assert.match(data,/Cell size/);
    if(decision==='stale')layer.stable=[];
    if(decision==='driving')busy=true;
    if(decision==='deleted')store.deleteRevision('Lab',draft.id);
    return decision!=='decline';
  };
  await robot.proposeChanges(()=>busy);
  assert.equal(calls,1);assert.equal(robot.revision,decision==='accept'?draft.id:base.id);
  assert.equal(store.revision(base.id).grid.cells[shelf[0]],0);
  if(decision==='accept'){
    assert.deepEqual(store.setting('learned:'+draft.id,[]),shelf);
    assert.equal(robot.pose,null);
  }
  if(decision==='decline')assert.equal(store.lidarDraft(base.id,shelf,[]),undefined);
});
