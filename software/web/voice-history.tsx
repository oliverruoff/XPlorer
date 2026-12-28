import React from 'react';
import type {VoiceTurn} from '../server/voice-log.ts';
import type {PetSettings} from '../server/pet.ts';
import type {Voice} from '../server/pet-voice.ts';
import type {TranscriptionLanguage,TranscriptionMode,TranscriptionModel,VoiceLanguage} from '../server/voice.ts';

export type VoiceStatus={
  pet?:PetSettings&{visionReady:boolean;tripActive:boolean;tripStatus:string;canSearch:boolean;searching:boolean;resting:boolean;automaticDeep:boolean;searchDue:number|null;activity:{at:number;label:string}[];lastLook?:{at:number;result:'found'|'empty'|'error'};
    person:string;voices:Voice[];routerReady:boolean;routerSaved:boolean;chatModel:string|null;confidence:number|null;timing:{route:string;ms:number}|null;error:string|null;deep:boolean};
  cloudTest?:{at:number;error:string|null}|null;
  trainedWake?:{feedbackAt?:number;name:string;examples:number;negatives:number;threshold:number;enabled:boolean};
  enabled:boolean;available:boolean;ready:boolean;words:string[];phase:'idle'|'wake'|'capturing'|'transcribing'|'follow';
  language:VoiceLanguage;languages:VoiceLanguage[];
  transcriptionMode:TranscriptionMode;cloudAvailable:boolean;
  cloudModel:TranscriptionModel;cloudLanguage:TranscriptionLanguage;cloudKeySource:'dashboard'|'environment'|null;
  lastEvent:{type:'wake'|'recognized'|'empty';at:number;word?:string;source?:'local'|'openai'|'fallback'}|null;
};

export function wakeStatus(voice:VoiceStatus) {
  const words=voice.trainedWake?.enabled?[...voice.words,voice.trainedWake.name]:voice.words;
  if(!words.length) return 'No wake words configured';
  if(voice.pet?.deep)return 'Tiefstandby · Mikrofon aus';
  if(voice.phase==='follow')return 'Gespräch läuft · Befehle mit Weckwort';
  if(voice.phase==='wake') return voice.lastEvent?.word?`Heard “${voice.lastEvent.word}”`:'Wake word detected';
  if(voice.phase==='capturing') return 'Capturing speech…';
  if(voice.phase==='transcribing') return 'Transcribing with OpenAI…';
  if(!voice.ready) return 'Waiting for microphone…';
  return words.length===1?`Listening for “${words[0]}”`:`Listening for ${words.length} wake words`;
}

const stageLabels={queued:'Waiting for Pi',running:'Pi is processing',completed:'Completed',error:'Failed'};
const recognitionLabels={wake:'Wake word detected',recognized:'Speech recognized',empty:'No speech recognized'};

export function VoiceHistory({voice,turns,next,error,refresh,older}:{voice:VoiceStatus|null;turns:VoiceTurn[];next:number|null;error:string;refresh:()=>void;older:()=>void}) {
  const status=!voice?'Connecting…':!voice.available?'Voice engine unavailable':!voice.enabled?'Wake-word listening off':
    wakeStatus(voice);
  return <section className="workspace voice-history">
    <div className="card-title"><h2>Voice logs</h2><button onClick={refresh}>Refresh</button></div>
    <div className="voice-live" role="status">
      <strong>{status}</strong>
      {voice?.lastEvent&&<span>{recognitionLabels[voice.lastEvent.type]}{voice.lastEvent.word&&` · ${voice.lastEvent.word}`} · {new Date(voice.lastEvent.at).toLocaleTimeString()}</span>}
    </div>
    {error?<p role="alert">{error}</p>:turns.length===0?<p className="muted">No recognized voice commands yet.</p>:
      <ol className="voice-turns">{turns.map(turn=><li key={turn.id}>
        <div className="turn-meta"><time dateTime={new Date(turn.createdAt).toISOString()}>{new Date(turn.createdAt).toLocaleString()}</time><span>{stageLabels[turn.status]}</span></div>
        <dl><dt>Recognized speech</dt><dd>{turn.transcript}</dd>
          {turn.status==='running'&&!turn.reply&&!turn.tools.length&&<><dt>Pi</dt><dd>Preparing a response…</dd></>}
          {turn.reply&&<><dt>Pi response</dt><dd>{turn.reply}</dd></>}
          {turn.tools.length>0&&<><dt>Actions</dt><dd><ul>{turn.tools.map(tool=><li key={tool.id}><code>{tool.name}</code> · {tool.status}{(tool.input&&tool.input!=='{}'||tool.result)&&<details><summary>Details</summary>
              {tool.input&&tool.input!=='{}'&&<div>Input · {tool.input}</div>}{tool.result&&<div>Result · {tool.result}</div>}
            </details>}</li>)}</ul></dd></>}
          {turn.error&&<><dt>Error</dt><dd>{turn.error}</dd></>}
        </dl>
      </li>)}</ol>}
    {next!==null&&<button onClick={older}>Load older</button>}
  </section>;
}
