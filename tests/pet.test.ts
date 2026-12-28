import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,writeFileSync,statSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createApp} from '../software/server/app.ts';
import {Pet,petSettings,quiet,reflex} from '../software/server/pet.ts';
import {Standby,defaults} from '../software/server/standby.ts';

import {Visits} from '../software/server/presence.ts';
import {Media} from '../software/server/media.ts';
import {Camera} from '../software/server/camera.ts';
import {petSound} from '../software/server/sounds.ts';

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
  standby.tick(false,standby.since+701000,false);
  assert.equal(standby.mode,'standby');
  standby.tick(false,standby.since+800000,false);
  assert.equal(standby.mode,'deep');
  standby.tick(false,standby.since+810000,true);
  assert.equal(standby.mode,'standby');
  standby.set('deep');
  standby.tick(false,standby.since+820000,true);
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

test('only a new visit triggers an autonomous greeting',()=>{
  const visits=new Visits();
  assert.equal(visits.observe(true,0),true);
  assert.equal(visits.observe(true,60_000),false);
  visits.observe(false,90_000);
  assert.equal(visits.observe(true,110_000),false);
  visits.observe(false,120_000);
  visits.observe(false,130_000);
  assert.equal(visits.observe(true,140_000),false);
  assert.equal(visits.observe(true,1_000_000),false);
  visits.observe(false,1_010_000);
  visits.observe(false,1_020_000);
  assert.equal(visits.observe(true,1_030_000),true);
});

test('pet reflexes are whole requests, successive strokes change the reaction',()=>{
  for(const [text,action] of Object.entries({'Fein gemacht!':'praise','Such mich':'seek','Ich hab dich lieb':'cuddle',
    'Spiel mit mir':'play','Kuckuck!':'peek','Gute Nacht':'bye'}))assert.equal(reflex(text),action);
  for(const text of ['such mich nicht','wo bin ich','spiel mit mir und fahr los','ich habe dich'])assert.equal(reflex(text),undefined);
  const pet=new Pet();
  assert.deepEqual([1,1000,2200,18000].map(t=>pet.touch(t)),[false,false,true,false]);
  const sounds=new Set<string>();
  for(const call of ['purr','found','seek','bounce','sleepy'] as const){
    const wav=petSound(call);
    assert.equal(wav.readUInt32LE(40),wav.length-44);
    assert.ok(wav.length>10000&&wav.length<40000);
    sounds.add(wav.toString('base64'));
  }
  assert.equal(sounds.size,5);
});

test('speech switch prevents synthesis for both replies and speak tools, even with a cloud voice',async()=>{
  const media=new Media(new Camera(),false,false,()=>{});
  media.voice=()=>'nova';
  let renders=0;
  media.petVoice.render=async()=>{renders++;return Buffer.alloc(0);};
  const calls:string[]=[];
  media.sound=async mood=>{calls.push(mood);return {status:'completed',mood};};
  media.setSpeech(false);
  await media.command('speak',{text:'Hallo',mood:'happy'});
  await media.speak('Guten Abend','greeting');
  assert.equal(renders,0);
  assert.deepEqual(calls,['happy','greeting']);
});

test('speech switch and search survive restart and older settings clients',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-quiet-'));
  const opts={directory,simulated:true,provider:'off',openDashboard:true} as const;
  let {app}=await createApp(opts);
  try{
    const original=(await app.inject('/api/voice')).json().pet;
    assert.equal(original.speechEnabled,true);
    assert.equal(original.searchTrips,false);
    assert.equal((await app.inject({method:'POST',url:'/api/voice/pet/trip',payload:{action:'start'}})).statusCode,400);
    const save=(payload:object)=>app.inject({method:'POST',url:'/api/voice/pet',payload});
    assert.equal((await save({...original,speechEnabled:false,searchTrips:true,searchMinutes:5})).statusCode,200);
    delete original.speechEnabled;
    delete original.searchMinutes;
    delete original.searchTrips;
    assert.equal((await save(original)).statusCode,200);
    await app.close();
    app=(await createApp(opts)).app;
    const saved=(await app.inject('/api/voice')).json().pet;
    assert.equal(saved.speechEnabled,false);
    assert.equal(saved.searchMinutes,5);
    assert.equal(saved.searchTrips,true);
    assert.equal(saved.voice,original.voice);
    assert.equal((await app.inject({method:'POST',url:'/api/voice/pet/play',payload:{action:'seek'}})).statusCode,409);
    assert.equal((await app.inject({method:'POST',url:'/api/voice/pet/play',payload:{action:'cuddle'}})).statusCode,200);
  }finally{await app.close();rmSync(directory,{recursive:true,force:true});}
});

test('false alarm stores only the latest local signature once, never serializes it to clients',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-alarm-'));
  const opts={directory,simulated:true,provider:'off',openDashboard:true} as const;
  const seed=await createApp(opts);
  const example={blocks:23,frames:Array.from({length:24},()=>Array(12).fill(2))};
  seed.robot.store.set('trainedWake',{name:'Alfi',threshold:76,examples:[example,example,example],enabled:true});
  await seed.app.close();
  const worker=join(directory,'listener');
  const original=process.env.XPLORER_VOICE_PYTHON;
  writeFileSync(worker,`#!/bin/sh
echo '{"type":"ready"}'
if [ ! -e "${directory}/sent" ]; then
  touch "${directory}/sent"
  echo '${JSON.stringify({type:'wake',word:'Alfi',confidence:79,example})}'
fi
while read -r action; do :; done
`,{mode:0o700});
  process.env.XPLORER_VOICE_PYTHON=worker;
  const {app,robot}=await createApp({...opts,voice:true});
  try{
    let at;
    for(let i=0;i<60&&!at;i++){
      await delay(20);
      const status=await app.inject('/api/voice');
      assert.ok(!status.body.includes('frames'));
      at=status.json().trainedWake.feedbackAt;
    }
    assert.ok(at);
    const reject=(time:number)=>app.inject({method:'POST',url:'/api/voice/trained/false-alarm',payload:{at:time}});
    assert.equal((await reject(at-1)).statusCode,409);
    const response=await reject(at);
    assert.equal(response.statusCode,200);
    assert.equal(response.json().trainedWake.negatives,1);
    assert.ok(!response.body.includes('frames'));
    assert.equal((await reject(at)).statusCode,409);
    assert.deepEqual(robot.store.setting('trainedWake',{negatives:[]}).negatives,[example]);
  }finally{
    await app.close();
    if(original===undefined)delete process.env.XPLORER_VOICE_PYTHON;else process.env.XPLORER_VOICE_PYTHON=original;
    rmSync(directory,{recursive:true,force:true});
  }
});
