import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../software/server/app.ts';

test('chat settings validate both fields and survive a restart',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-chat-'));
  const start=()=>createApp({directory,simulated:true,provider:'simulator',openDashboard:true});
  let {app}=await start();
  const url='/api/chat/settings';
  const save=(model:string,reasoning:string)=>app.inject({method:'POST',url,payload:{model,reasoning}});
  try{
    assert.deepEqual((await app.inject(url)).json(),{model:'gpt-6.2-sol',reasoning:'medium',models:[]});
    assert.equal((await save(' gpt-6.2-astra ','high')).statusCode,200);
    assert.equal((await save(' ','low')).statusCode,400);
    assert.equal((await save('gpt-6.2-sol','unknown')).statusCode,400);
    await app.close();
    ({app}=await start());
    assert.deepEqual((await app.inject(url)).json(),{model:'gpt-6.2-astra',reasoning:'high',models:[]});
  }finally{
    await app.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
