import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import type {VoiceTurn} from '../software/server/voice-log.ts';
import {createApp} from '../software/server/app.ts';

test('voice toggle persists and exact recognized text and reply survive a restart',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-voice-'));
  const worker=join(directory,'voice-fixture');
  const previous=process.env.XPLORER_VOICE_PYTHON;
  writeFileSync(worker,`#!/bin/sh
printf '%s\n' '{"type":"ready"}' '{"type":"wake","word":"Explorer"}'
read -r action
if [ "$action" = capture ]; then
  printf '%s\n' '{"type":"transcript","text":"  battery status  "}'
fi
while read -r action; do :; done
`,{mode:0o700});
  process.env.XPLORER_VOICE_PYTHON=worker;
  const options={directory,token:'',openDashboard:true,simulated:true,provider:'simulator',voice:true};
  let active:Awaited<ReturnType<typeof createApp>>|undefined;
  const local={remoteAddress:'127.0.0.1'};
  try {
    active=await createApp(options);
    let logged:VoiceTurn|undefined;
    for(let i=0;i<60;i++) {
      const response:{statusCode:number;json:()=>{turns:VoiceTurn[]}}=await active.app.inject({url:'/api/logs/voice',...local});
      assert.equal(response.statusCode,200);
      logged=response.json().turns[0];
      if(logged?.status==='completed') break;
      await delay(20);
    }
    assert.equal(logged?.transcript,'  battery status  ');
    assert.ok(logged);
    assert.match(logged.reply,/Simulated battery 78%/);
    assert.deepEqual(logged.tools,[]);
    const lan=await active.app.inject({url:'/api/logs/voice',remoteAddress:'192.0.2.4'});
    assert.equal(lan.statusCode,200);
    assert.equal(lan.json().turns[0].transcript,logged.transcript);
    const setWord=(action:'add'|'remove',word:string)=>active!.app.inject({
      method:'POST',url:'/api/voice/words',payload:{action,word}
    });
    const extra=await setWord('add','Computer');
    assert.deepEqual(extra.json().words,['Explorer','Computer']);
    const duplicate=await setWord('add','computer');
    assert.deepEqual(duplicate.json().words,['Explorer','Computer']);
    const removed=await setWord('remove','Explorer');
    assert.deepEqual(removed.json().words,['Computer']);
    const empty=await setWord('remove','Computer');
    assert.deepEqual([empty.json().words,empty.json().ready],[[],false]);
    await setWord('add','Computer');
    const disabled=await active.app.inject({method:'POST',url:'/api/voice/listening',payload:{enabled:false}});
    assert.deepEqual([disabled.json().enabled,disabled.json().ready],[false,false]);
    await active.app.close();
    active=undefined;
    active=await createApp(options);
    const state=await active.app.inject('/api/voice');
    assert.deepEqual([state.json().enabled,state.json().ready,state.json().words],[false,false,['Computer']]);
    const history=await active.app.inject({url:'/api/logs/voice',...local});
    assert.ok(history.json().turns.some((turn:VoiceTurn)=>turn.id===logged.id&&turn.reply===logged.reply));
  } finally {
    await active?.app.close();
    if(previous===undefined) delete process.env.XPLORER_VOICE_PYTHON;
    else process.env.XPLORER_VOICE_PYTHON=previous;
    rmSync(directory,{recursive:true,force:true});
  }
});
