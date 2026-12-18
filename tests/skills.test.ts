import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Skills,skillTool} from '../software/server/skills.ts';
import {createApp} from '../software/server/app.ts';

const draft='---\nname: tea-time\ndescription: Tea routine\nmetadata:\n  requiredEnv: [TEA_KEY]\n  optionalEnv: [TEA_URL]\n---\nAsk which tea.';
test('terminal can propose but not activate; changes apply to running tools',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'skills-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const skills=new Skills(dir);
  const terminal=skillTool(dir,true),chat=skillTool(dir);
  const proposal={action:'propose',text:draft};
  await assert.rejects(chat.execute('',proposal,undefined),/terminal/);
  await terminal.execute('',proposal,undefined);
  assert.throws(()=>skills.change({action:'add',text:draft}),/Duplicate/);
  assert.throws(()=>skills.change({action:'add',text:draft.replace('tea-time','../bad')}));
  const read={action:'read',name:'tea-time'};
  await assert.rejects(chat.execute('',read,undefined),/disabled/);
  const save={action:'save',name:'tea-time',enabled:true};
  assert.throws(()=>skills.change({...save,env:{}}),/required/);
  assert.throws(()=>skills.change({...save,env:{PATH:'bad'}}));
  const result=skills.change({...save,env:{TEA_KEY:'private-value'}});
  assert.ok(!JSON.stringify(result).includes('private-value'));
  assert.equal(statSync(skills.file).mode&0o777,0o600);
  assert.equal((await chat.execute('',read,undefined)).content[0].text,draft);
  skills.change({...save,enabled:false,env:{TEA_KEY:''}});
  await assert.rejects(chat.execute('',read,undefined),/disabled/);
  skills.change({action:'remove',name:'tea-time'});
  assert.equal(skills.list().length,2);
});

test('bundled memory persists inside robot data',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'memory-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const call={action:'run',name:'memory'};
  await new Skills(dir).invoke({...call,args:['save-memory','--topic','food','--memory','Likes apples']});
  assert.match(await new Skills(dir).invoke({...call,args:['read-memory','--topic','food']}),/Likes apples/);
});

test('open dashboard accepts settings requests from any client without a cookie',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'open-dashboard-'));
  const {app}=await createApp({directory,token:'',openDashboard:true,simulated:true,provider:'pi'});
  t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});});
  for(const url of ['/api/skills','/api/cron','/api/logs/voice']) {
    const response=await app.inject({url,remoteAddress:'192.0.2.42'});
    assert.equal(response.statusCode,200,url);
  }
});

test('settings are authenticated; HA health uses the saved token without disclosing it',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'ha-'));
  const token='dashboard-key-123456';
  const {app}=await createApp({directory,token,simulated:true,provider:'simulator'});
  let authorized=false;
  const server=createServer((req,res)=>{
    authorized=req.url==='/api/'&&req.headers.authorization==='Bearer secret-test-token';
    res.writeHead(authorized?200:401,{'content-type':'application/json'}).end('{}');
  });
  t.after(async()=>{server.close();await app.close();rmSync(directory,{recursive:true,force:true});});
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  const address=server.address();
  assert.ok(address&&typeof address!=='string');
  const url='/api/skills';
  assert.equal((await app.inject(url)).statusCode,401);
  const login=await app.inject({method:'POST',url:'/api/login',payload:{token}});
  const headers={cookie:login.headers['set-cookie'] as string};
  const save=(env:object)=>app.inject({method:'POST',url,headers,payload:{action:'save',name:'home-assistant',enabled:true,env}});
  assert.equal((await save({})).statusCode,400);
  const response=await save({HOME_ASSISTANT_TOKEN:'secret-test-token',HOME_ASSISTANT_URL:`http://127.0.0.1:${address.port}`});
  assert.equal(response.statusCode,200);
  assert.ok(!response.body.includes('secret-test-token'));
  assert.equal((await save({HOME_ASSISTANT_URL:'http://example.org'})).statusCode,400);
  const check=await app.inject({method:'POST',url:url+'/home-assistant/test',headers,payload:{}});
  assert.equal(check.statusCode,200,check.body);
  assert.ok(authorized);
  await assert.rejects(new Skills(directory).invoke({action:'run',name:'home-assistant',args:['create-automation','--config-f','skills.json']}),/config-json/);
});
