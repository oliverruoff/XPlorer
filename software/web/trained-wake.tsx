import React,{useEffect,useRef,useState} from 'react';
import type {VoiceStatus} from './voice-history.tsx';
import {voiceCaptureEvents} from './wake-word-dialog.tsx';
import {SettingsForm} from './settings-page.tsx';

type Profile=NonNullable<VoiceStatus['trainedWake']>;
type Settings=Omit<Profile,'examples'>;
type CaptureEvent={type:'ready'|'recorded'}|{type:'error';text:string}|{type:'wake-score';score:number};

export function TrainedWakeSettings({profile,disabled,save}:{profile:Profile;disabled:boolean;
  save:(settings:Settings&{remove?:number})=>Promise<void>}) {
  const {name,threshold,enabled,examples}=profile;
  const [settings,setSettings]=useState<Settings>({name,threshold,enabled});
  const [phase,setPhase]=useState('');
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [scores,setScores]=useState<number[]>([]);
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  useEffect(()=>setSettings({name,threshold,enabled}),[name,threshold,enabled]);
  useEffect(()=>setScores([]),[examples]);
  const busy=disabled||!!phase;

  const capture=async(test:boolean)=>{
    const controller=new AbortController();
    request.current=controller;
    setPhase('Starting the robot microphone…');
    setError('');
    setMessage('');
    try {
      let completed=false;
      for await(const event of voiceCaptureEvents<CaptureEvent>('/api/voice/trained/capture',controller.signal,{test})) {
        if(controller.signal.aborted) return;
        if(event.type==='error') throw new Error(event.text);
        if(event.type==='ready') setPhase(test?'Say the wake word or another short phrase now, then pause.':
          'Say your wake word once now, then pause.');
        if(event.type==='recorded') {
          completed=true;
          setMessage('Example saved.');
        }
        if(event.type==='wake-score') {
          completed=true;
          setScores(previous=>[event.score,...previous].slice(0,5));
        }
      }
      if(!completed&&!controller.signal.aborted) throw new Error('Recording was interrupted. Try again.');
    } catch(error) {
      if(!controller.signal.aborted) setError((error as Error).message);
    } finally {
      request.current=null;
      setPhase('');
    }
  };

  const removeExample=async(remove:number)=>{
    setPhase('Saving…');
    setError('');
    setMessage('');
    try {
      await save({name,threshold,enabled:enabled&&examples>3,remove});
      setMessage('Example removed.');
    } catch(error) {setError((error as Error).message);}
    finally {setPhase('');}
  };

  return <details>
    <summary>Train a custom wake word{enabled?` · ${name} active`:''}</summary>
    <p className="muted">Record 3–8 examples on the robot. Use your normal voice and vary your distance.
      Only matching features are saved, locally on the robot.</p>
    <p>{examples} of 8 examples recorded</p>
    {examples>0&&<ul className="wake-words" aria-label="Training examples">
      {Array.from({length:examples},(_,index)=><li key={index}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
          <path d="M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4"/>
        </svg>
        <button type="button" disabled={busy} aria-label={`Remove example ${index+1}`} onClick={()=>void removeExample(index)}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>
          </svg>
        </button>
      </li>)}
    </ul>}
    <div className="actions">
      <button type="button" disabled={busy||examples>=8} onClick={()=>void capture(false)}>Record example</button>
      <button type="button" disabled={busy||examples<3} onClick={()=>void capture(true)}>Test with a fresh recording</button>
      {request.current&&<button type="button" onClick={()=>request.current?.abort()}>Cancel recording</button>}
    </div>
    <p className="muted">Test your wake word and similar-sounding phrases. Tests do not start a command.
      Lower the threshold if your word is missed; raise it if other phrases match.</p>
    <SettingsForm className="trained-wake-form" key={`${name}/${threshold}/${enabled}`} save={async ()=>{
      if(settings.enabled&&!settings.name.trim())throw Error('Bitte gib einen Namen für das trainierte Weckwort ein.');
      await save(settings);
    }}>
      <label className="trained-wake-field"><span>Custom wake word name</span>
        <input name="name" type="text" placeholder="Alf.E" maxLength={80} value={settings.name} disabled={busy}
          onChange={event=>setSettings({...settings,name:event.target.value})}/>
      </label>
      <label className="trained-wake-field"><span>Match threshold: {settings.threshold}</span>
        <input name="threshold" type="range" min={45} max={95} value={settings.threshold} disabled={busy}
          onChange={event=>setSettings({...settings,threshold:Number(event.target.value)})}/>
      </label>
      {scores.length>0&&<ul aria-label="Recent test results, newest first">
        {scores.map((score,index)=><li key={index}>{score} / 100 · {score>=settings.threshold?'Match':'No match'}</li>)}
      </ul>}
      <label className="setting-row"><span>Use trained wake word alongside existing wake words</span>
        <input name="enabled" type="checkbox" checked={settings.enabled} disabled={busy||examples<3}
          onChange={event=>setSettings({...settings,enabled:event.target.checked})}/>
      </label>
    </SettingsForm>
    {(phase||message)&&<p role="status">{phase||message}</p>}
    {error&&<p role="alert" className="wake-error">{error}</p>}
  </details>;
}
