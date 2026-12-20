import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createApp} from '../software/server/app.ts';
import {activeDataDirectory,backupContentType} from '../software/server/backup.ts';

test('backup restores committed settings, a map with annotations and texture, skills and memories',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-backup-test-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const options={directory,token:'',openDashboard:true,simulated:true,provider:'simulator'};
  const {app,robot}=await createApp(options);
  const {store}=robot;
  const exportUrl='/api/backup/export';
  const restore=(payload:Buffer)=>app.inject({method:'POST',url:'/api/backup/restore',payload,
    headers:{'content-type':backupContentType}});
  const pose={x:0,y:0,heading:0};
  const annotations=[{kind:'poi' as const,name:'Küche',center:{x:0,y:0},radius:.15}];
  const map=store.saveDraft('Ground Floor',{width:1,height:1,resolution:.05,origin:pose,cells:[0]},annotations);
  store.activate(map.floor,map.id);
  const jpeg=Buffer.alloc(300_000,42);
  store.saveMapTexture(map.id,{id:'fixture',slot:'fixture',pose,receivedAt:1},jpeg);
  store.set('robotName','Backup Bot');
  mkdirSync(join(directory,'memory','topics'),{recursive:true});
  writeFileSync(join(directory,'memory','topics','test.md'),'Eine Erinnerung');
  writeFileSync(join(directory,'skills.json'),'[]');
  try {
    const exported=await app.inject({url:exportUrl});
    assert.equal(exported.statusCode,200);
    assert.equal(exported.headers['content-type'],backupContentType);
    assert.equal((await restore(exported.rawPayload.subarray(0,-1))).statusCode,409);
    assert.equal(activeDataDirectory(directory),directory);
    store.set('robotName','After Backup');
    const restored=await restore(exported.rawPayload);
    assert.equal(restored.statusCode,200,restored.body);
    assert.equal(store.setting('robotName',''),'After Backup');
  } finally {await app.close();}

  const reopened=await createApp(options);
  try {
    const store=reopened.robot.store;
    assert.equal(store.setting('robotName',''),'Backup Bot');
    assert.equal(store.floors()[0].active,map.id);
    assert.deepEqual(store.revision(map.id),map);
    assert.deepEqual(Buffer.from(store.mapTextureImage(map.id,'fixture')!),jpeg);
    assert.equal(readFileSync(join(store.directory,'memory','topics','test.md'),'utf8'),'Eine Erinnerung');
    assert.equal(readFileSync(join(store.directory,'skills.json'),'utf8'),'[]');
  } finally {await reopened.app.close();}
});
