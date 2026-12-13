import assert from 'node:assert/strict';
import {test} from 'node:test';
import {probeTranscription,transcribeCommand} from '../software/server/voice.ts';

test('online probe requires the expected phrase, never a fallback',async context=>{
  let response=Response.json({text:'Der Himmel ist blau.'});
  context.mock.method(globalThis,'fetch',async()=>response);
  const check=(lang:'de'|'en')=>probeTranscription(lang,'whisper-1','fixture',new AbortController().signal);
  assert.equal(await check('de'),null);
  response=Response.json({text:'The sky is blue.'});
  assert.equal(await check('en'),null);
  response=Response.json({text:'Something else'});
  assert.match(await check('en')??'',/misheard/);
  response=new Response(null,{status:401});
  assert.equal(await check('de'),'API key rejected');
});

test('cloud transcription sends bounded WAV and preserves the local result on failure',async context=>{
  const original=process.env.XPLORER_TRANSCRIPTION_API_KEY;
  process.env.XPLORER_TRANSCRIPTION_API_KEY='fixture-key';
  const audio={type:'transcript' as const,text:'der lokale text',pcm:Buffer.alloc(3200).toString('base64')};
  let outcome:'ok'|'offline'|'empty'|'rate-limit'='ok';
  const request=context.mock.method(globalThis,'fetch',async(input:URL|string|Request,init?:RequestInit)=>{
    assert.equal(input,'https://api.openai.com/v1/audio/transcriptions');
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer fixture-key');
    const body=init?.body as FormData;
    assert.equal(body.get('model'),'gpt-transcribe');
    assert.equal(body.get('languages[]'),'de');
    const wav=Buffer.from(await (body.get('file') as Blob).arrayBuffer());
    assert.equal(wav.toString('ascii',0,4),'RIFF');
    assert.equal(wav.readUInt32LE(40),3200);
    if(outcome==='offline') throw new TypeError('Network unavailable');
    if(outcome==='rate-limit') return new Response(null,{status:429});
    return Response.json({text:outcome==='ok'?'Das Cloud-Ergebnis.':''});
  });
  const signal=new AbortController().signal;
  try {
    assert.deepEqual(await transcribeCommand(audio,'de',signal),{text:'Das Cloud-Ergebnis.',source:'openai'});
    for(const failure of ['offline','empty','rate-limit'] as const) {
      outcome=failure;
      assert.deepEqual(await transcribeCommand(audio,'de',signal),{text:audio.text,source:'fallback'});
    }
    assert.deepEqual(await transcribeCommand({...audio,text:''},'de',signal),{text:'',source:'local'});
    assert.deepEqual(await transcribeCommand(audio,'de',AbortSignal.abort()),{text:audio.text,source:'local'});
    assert.equal(request.mock.callCount(),4);
  } finally {
    if(original===undefined) delete process.env.XPLORER_TRANSCRIPTION_API_KEY;
    else process.env.XPLORER_TRANSCRIPTION_API_KEY=original;
  }
});
