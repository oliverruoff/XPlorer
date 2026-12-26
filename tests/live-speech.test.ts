import assert from 'node:assert/strict';
import test from 'node:test';
import {Media} from '../software/server/media.ts';
import {Camera} from '../software/server/camera.ts';

test('live listening permits speech, while live talk reserves the speaker',async t=>{
  const media=new Media(new Camera(),false,false,()=>{});
  let pauses=0,resumes=0,played=0;
  media.pauseVoice=async()=>{pauses++;};
  media.resumeVoice=()=>{resumes++;};
  t.mock.method(media,'speaker' as never,async()=>{played++;});
  const session=new AbortController();
  await media.liveAudio(session.signal,async (_,claim,release)=>{
    assert.ok(media.canPlayWhileListening);
    const reply=media.speak('Hallo');
    assert.equal(claim(),false);
    await reply;
    assert.equal(played,1);
    assert.equal(resumes,0);
    assert.ok(claim());
    assert.ok(media.liveTalking);
    await assert.rejects(media.speak('Pause'),/already in use/);
    release();
    await media.speak('Weiter');
    assert.equal(played,2);
  });
  assert.equal(pauses,1);
  assert.equal(resumes,1);
  assert.equal(media.busy,false);
  assert.equal(media.canPlayWhileListening,false);
});
