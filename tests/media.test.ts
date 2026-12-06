import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {Camera} from '../software/server/camera.ts';
import {Media} from '../software/server/media.ts';
import {soundCues} from '../software/server/media-schema.ts';
import {robotSound} from '../software/server/sounds.ts';
import {createApp} from '../software/server/app.ts';
import analyzePhoto from '../software/agent/tools/analyze-photo.ts';

test('moods have distinct deterministic, bounded WAV voices',()=>{
  const fingerprints=new Set<string>();
  for(const mood of soundCues) {
    const sound=robotSound(mood);
    const length=sound.readUInt32LE(40);
    assert.equal(sound.toString('ascii',0,4),'RIFF');
    assert.equal(length,sound.length-44);
    assert.equal(sound.readUInt32LE(24),16000);
    const duration=length/(2*16000);
    if(mood==='wake-acknowledged') assert.ok(duration>=.35&&duration<=.5);
    else assert.ok(duration>=.95&&duration<=1.8);
    assert.equal(sound.readInt16LE(44),0);
    assert.equal(sound.readInt16LE(sound.length-2),0);
    assert.ok(sound.subarray(44).some(byte=>byte!==0));
    const peakLimit=mood==='wake-acknowledged'?12500:9000;
    for(let i=44;i<sound.length;i+=2) assert.ok(Math.abs(sound.readInt16LE(i))<peakLimit);
    fingerprints.add(createHash('sha256').update(sound).digest('hex'));
    assert.deepEqual(sound,robotSound(mood));
  }
  assert.equal(fingerprints.size,soundCues.length);
});

test('question and sadness sustain opposite pitch contours',()=>{
  const windows=[.15,.3,.45,.6,.75, .9];
  for(const [cue,direction] of [['confused',1],['sad',-1]] as const) {
    const sound=robotSound(cue);
    const length=(sound.length-44)/2;
    const counts=windows.map(fraction=>{
      const start=Math.floor(fraction*length)-320;
      let crossings=0;
      for(let sample=start;sample<start+640;sample++) {
        if(sound.readInt16LE(44+2*sample)<=0&&sound.readInt16LE(46+2*sample)>0) crossings++;
      }
      return crossings;
    });
    for(let i=1;i<counts.length;i++) assert.ok(direction*(counts[i]-counts[i-1])>=0);
    assert.ok(direction*(counts.at(-1)!-counts[0])>=5);
  }
});

test('photo analysis attaches the requested frame only for an image model',async()=>{
  const jpeg=Buffer.from([255,216,1,2,255,217]);
  class CameraFixture extends Camera {
    async snapshot() { return jpeg; }
  }
  const media=new Media(new CameraFixture(),true,false,()=>{});
  const photo=await media.command('take-photo',{}) as {id:string};
  const args={id:photo.id,question:'What is visible?'};
  const supported=await analyzePhoto(media,()=>true).execute('test',args,undefined,undefined,{} as never);
  assert.deepEqual(supported.content[1],{type:'image',mimeType:'image/jpeg',data:jpeg.toString('base64')});
  const unsupported=await analyzePhoto(media,()=>false).execute('test',args,undefined,undefined,{} as never);
  assert.match((unsupported.details as {detail:string}).detail,/does not accept images/);
  await media.command('delete-media',{id:photo.id});
  const deleted=await analyzePhoto(media,()=>true).execute('test',args,undefined,undefined,{} as never);
  assert.match((deleted.details as {detail:string}).detail,/unavailable/);
});

test('media endpoints require login and enforce bounded recording and deletion',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'xplorer-media-'));
  const token='test-media-access-key';
  const {app}=await createApp({directory,token,simulated:true,provider:'simulator'});
  try {
    assert.equal((await app.inject('/api/media/sound/happy')).statusCode,401);
    const login=await app.inject({method:'POST',url:'/api/login',payload:{token}});
    const cookie=String(login.headers['set-cookie']).split(';')[0];
    const headers={cookie};
    const wake=await app.inject({url:'/api/media/sound/wake-acknowledged',headers});
    assert.deepEqual(wake.rawPayload,robotSound('wake-acknowledged'));
    const post=(path:string,payload:object)=>app.inject({method:'POST',url:'/api/media/'+path,headers,payload});
    assert.equal((await post('record-audio',{seconds:11})).statusCode,400);
    assert.equal((await post('express-mood',{mood:'raw-command'})).statusCode,400);
    assert.equal((await post('take-photo',{})).statusCode,409);
    const recording=(await post('record-audio',{seconds:1})).json();
    assert.equal(recording.simulated,true);
    const url='/api/media/file/'+recording.id;
    const file=await app.inject({url,headers});
    assert.equal(file.headers['content-type'],'audio/wav');
    assert.equal(file.rawPayload.length,32044);
    assert.equal(file.headers['cache-control'],'no-store');
    assert.equal((await post('play-audio',{id:recording.id})).json().status,'simulated');
    assert.equal((await post('delete-media',{id:recording.id})).json().deleted,true);
    assert.equal((await app.inject({url,headers})).statusCode,404);
  } finally {await app.close();rmSync(directory,{recursive:true,force:true});}
});
