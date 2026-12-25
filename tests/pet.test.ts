import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,writeFileSync,statSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createApp} from '../software/server/app.ts';
import {Pet,petSettings,quiet,reflex} from '../software/server/pet.ts';
import {Standby,defaults} from '../software/server/standby.ts';

test('local gestures require a complete command',()=>{
  assert.equal(reflex('Bitte nick mal!'),'nod');
  assert.equal(reflex('Schau mal nach rechts.'),'look-right');
  assert.equal(reflex('Stopp!'),'stop');
  assert.equal(reflex('Wie geht’s dir?'),'mood');
  for(const text of ['nicht nicken','nick mal nicht','schau nach links und fahr los','was heißt stopp'])
    assert.equal(reflex(text),undefined);
});

test('overnight quiet hours and docked microphone preserve manual deep sleep',()=>{
  assert.deepEqual([7,8,21,22].map(hour=>quiet(hour,22,8)),[true,false,false,true]);
  const standby=new Standby(defaults,()=>{});
  standby.tick(false,standby.since+700000,true);
  assert.equal(standby.mode,'standby');
  standby.tick(false,standby.since+700000,false);
  assert.equal(standby.mode,'deep');
  standby.tick(false,standby.since+710000,true);
  assert.equal(standby.mode,'deep');
});

test('optional router key is private, removable and never returned to the dashboard',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-router-'));
  const {app}=await createApp({directory,simulated:true,provider:'off',openDashboard:true});
  try{
    const config=(await app.inject('/api/voice')).json().pet;
    const path=join(directory,'openrouter-voice.key');
    const save=(router:boolean,routerKey:string|null)=>app.inject({method:'POST',url:'/api/voice/pet',payload:{...config,router,routerKey}});
    const reply=await save(true,'fixture-private-value');
    assert.equal(reply.statusCode,200);
    assert.equal(reply.json().pet.routerSaved,true);
    assert.equal(reply.body.includes('fixture-private-value'),false);
    assert.equal(statSync(path).mode&0o777,0o600);
    assert.equal((await save(false,null)).json().pet.routerSaved,false);
    assert.equal(existsSync(path),false);
  }finally{await app.close();rmSync(directory,{recursive:true,force:true});}
});

test('short conversations carry at most five turns and reject model actions',async()=>{
  const pet=new Pet();
  const settings=petSettings.parse({voice:'chirps',follow:true,router:false,model:'test/test',idleMinutes:0,quietStart:22,quietEnd:8});
  const talk=()=>pet.talk('Warum?', 'de',settings,{},true,new AbortController().signal);
  for(let i=0;i<8;i++)pet.remember(String(i),'ok');
  let history;
  pet.quick=async(_,input)=>{
    history=JSON.parse(input).history.map((item:{user:string})=>item.user);
    return JSON.stringify({intent:'talk',mood:'happy',speech:'Weil ich dich mag!'});
  };
  assert.equal((await talk())?.speech,'Weil ich dich mag!');
  assert.deepEqual(history,['3','4','5','6','7']);
  pet.quick=async()=>JSON.stringify({intent:'talk',mood:'happy',speech:'Ja!',gesture:'look-left'});
  assert.equal(await talk(),undefined);
  pet.quick=async()=>JSON.stringify({intent:'agent'});
  assert.equal(await talk(),undefined);
  pet.quick=async()=>JSON.stringify({intent:'clarify'});
  assert.equal(await talk(),undefined);
  assert.equal(pet.error,null);
  pet.quick=async()=>JSON.stringify({intent:'action'});
  assert.equal((await talk())?.requiresWake,true);
});

for(const butler of [false,true])test(`local greeting and motion-free follow-up without chat provider (Butler: ${butler})`,async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-pet-'));
  const worker=join(directory,'listener');
  const original=process.env.XPLORER_VOICE_PYTHON;
  writeFileSync(worker,`#!/bin/sh
echo '{"type":"ready"}'
if [ "$XPLORER_COMMAND_LANGUAGE" = de ]; then
  echo '{"type":"wake","word":"hallo roboter","confidence":82}'
  read -r action
  echo '{"type":"transcript","text":"hallo"}'
  read -r action
  if [ "$action" = follow ]; then
    echo '{"type":"follow"}'
    echo '{"type":"transcript","text":"warum denn","follow":true}'
    read -r action
  fi
  if [ "$action" = follow ]; then
    echo '{"type":"follow"}'
    echo '{"type":"transcript","text":"nick mal","follow":true}'
  fi
fi
while read -r action; do :; done
`,{mode:0o700});
  const model=process.env.XPLORER_VOSK_MODEL_DE;
  process.env.XPLORER_VOICE_PYTHON=worker;
  process.env.XPLORER_VOSK_MODEL_DE='fixture';
  const {app,robot}=await createApp({directory,simulated:true,provider:'off',voice:true,openDashboard:true});
  let gestures=0;
  robot.gesture=async()=>{gestures++;};
  try{
    if(butler){
      const current=(await app.inject('/api/companion')).json();
      const result=await app.inject({method:'POST',url:'/api/companion',payload:{...current,personality:'Ein höflicher Butler.'}});
      assert.equal(result.statusCode,200);
    }
    const pet=(await app.inject('/api/voice')).json().pet;
    const saved=await app.inject({method:'POST',url:'/api/voice/pet',payload:{...pet,follow:true}});
    assert.equal(saved.statusCode,200);
    await app.inject({method:'POST',url:'/api/voice/language',payload:{language:'de'}});
    for(let i=0;i<60;i++){
      const {turns}=(await app.inject('/api/logs/voice')).json();
      if(turns.length===3){
        assert.match(turns[2].reply,butler?/Guten Tag, Sir.*Ihnen/:/Hallo/);
        assert.match(turns[1].reply,/Chat/);
        assert.doesNotMatch(turns[1].reply,/Weckwort/);
        assert.match(turns[0].reply,/Weckwort/);
        assert.equal(gestures,0);
        return;
      }
      await delay(20);
    }
    assert.fail('follow-up missing');
  }finally{
    await app.close();
    if(original===undefined)delete process.env.XPLORER_VOICE_PYTHON;else process.env.XPLORER_VOICE_PYTHON=original;
    if(model===undefined)delete process.env.XPLORER_VOSK_MODEL_DE;else process.env.XPLORER_VOSK_MODEL_DE=model;
    rmSync(directory,{recursive:true,force:true});
  }
});
