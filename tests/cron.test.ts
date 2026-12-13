import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Cron,nextRun} from '../software/server/cron.ts';
import {Store} from '../software/server/store.ts';

test('daily uses robot clock and advances after the target minute',()=>{
  const plan={daily:'09:15'};
  const today=nextRun(plan,+new Date(2026,1,1,8));
  assert.equal(today,+new Date(2026,1,1,9,15));
  assert.equal(nextRun(plan,today),+new Date(2026,1,2,9,15));
});
test('persistent routines dispatch once, skip busy and missed runs, and support pause and deletion',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'cron-')),store=new Store(dir);
  t.after(()=>{store.db.close();rmSync(dir,{recursive:true});});
  const cron=new Cron(store),save={action:'save',prompt:'Kitchen',schedule:{minutes:1}};
  assert.throws(()=>cron.update({...save,schedule:{minutes:0}}));
  cron.update(save,0);
  const {id}=new Cron(store).list()[0];
  const sent:string[]=[];
  const tick=(minute:number,busy=false)=>cron.tick(minute*60000,busy,async p=>{sent.push(p);},()=>false);
  await tick(0);await tick(1);await tick(1);await tick(2,true);await tick(5);
  assert.deepEqual(sent,['Kitchen']);
  cron.update({action:'toggle',id,enabled:false},300000);await tick(6);
  cron.update({...save,id,prompt:'Photo'},360000);
  cron.update({action:'toggle',id,enabled:true},360000);await tick(7);
  assert.deepEqual(sent,['Kitchen','Photo']);
  cron.update({action:'delete',id});assert.deepEqual(cron.list(),[]);
});
