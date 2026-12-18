import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../software/server/app.ts';

test('mobile chat does not grant voice history or admin access',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'xp-chat-'));
  const previous=process.env.XPLORER_CHAT_CLIENTS;
  t.after(async()=>{
    if(previous===undefined)delete process.env.XPLORER_CHAT_CLIENTS;
    else process.env.XPLORER_CHAT_CLIENTS=previous;
    await rm(directory,{force:true,recursive:true});
  });
  process.env.XPLORER_CHAT_CLIENTS='192.0.2.55';
  const {app}=await createApp({directory,token:'',openDashboard:true,simulated:true,provider:'pi'});
  try{
    // Empty prompts reach validation without calling the provider.
    const chat=(remoteAddress:string)=>app.inject({method:'POST',url:'/api/chat',remoteAddress,payload:{prompt:''}});
    assert.equal((await chat('::ffff:192.0.2.55')).statusCode,400);
    assert.equal((await chat('192.0.2.56')).statusCode,403);
    for(const url of ['/api/logs/voice','/api/cron','/api/skills']){
      assert.equal((await app.inject({url,remoteAddress:'192.0.2.55'})).statusCode,403);
    }
  }finally{await app.close();}
});
