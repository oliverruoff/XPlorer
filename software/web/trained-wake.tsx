import React,{useEffect,useRef,useState} from 'react';
import type {VoiceStatus} from './voice-history.tsx';
import {voiceCaptureEvents} from './wake-word-dialog.tsx';
import {SettingsForm} from './settings-page.tsx';

type Profile=NonNullable<VoiceStatus['trainedWake']>;
type Settings=Omit<Profile,'examples'|'negatives'>;
type CaptureEvent={type:'ready'|'recorded'}|{type:'error';text:string}|{type:'wake-score';score:number};

export function TrainedWakeSettings({profile,disabled,save}:{profile:Profile;disabled:boolean;
  save:(settings:Settings&{remove?:number;clearNegatives?:boolean})=>Promise<void>}) {
  const {name,threshold,enabled,examples,negatives}=profile;
  const [settings,setSettings]=useState<Settings>({name,threshold,enabled});
  const [phase,setPhase]=useState('');
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [scores,setScores]=useState<number[]>([]);
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  useEffect(()=>setSettings({name,threshold,enabled}),[name,threshold,enabled]);
  useEffect(()=>setScores([]),[examples,negatives]);
  const busy=disabled||!!phase;

  const capture=async(test:boolean,negative=false)=>{
    const controller=new AbortController();
    request.current=controller;
    setPhase('Mikrofon startet …');
    setError('');
    setMessage('');
    try {
      let completed=false;
      for await(const event of voiceCaptureEvents<CaptureEvent>('/api/voice/trained/capture',controller.signal,{test,negative})) {
        if(controller.signal.aborted) return;
        if(event.type==='error') throw new Error(event.text);
        if(event.type==='ready') setPhase(negative?'Sag jetzt einmal das Wort, das den Fehlalarm auslöst.':test?'Sag das Weckwort oder ein anderes kurzes Wort und warte kurz.':
          'Sag einmal dein Weckwort und warte kurz.');
        if(event.type==='recorded') {
          completed=true;
          setMessage(negative?'Gegenbeispiel gespeichert.':'Beispiel gespeichert.');
        }
        if(event.type==='wake-score') {
          completed=true;
          setScores(previous=>[event.score,...previous].slice(0,5));
        }
      }
      if(!completed&&!controller.signal.aborted) throw new Error('Aufnahme unterbrochen. Versuche es erneut.');
    } catch(error) {
      if(!controller.signal.aborted) setError((error as Error).message);
    } finally {
      request.current=null;
      setPhase('');
    }
  };

  const removeExample=async(remove:number)=>{
    setPhase('Speichere …');
    setError('');
    setMessage('');
    try {
      await save({name,threshold,enabled:enabled&&examples>3,remove});
      setMessage('Beispiel gelöscht.');
    } catch(error) {setError((error as Error).message);}
    finally {setPhase('');}
  };

  return <details>
    <summary>Eigenes Weckwort trainieren{enabled?` · ${name} aktiv`:''}</summary>
    <p className="muted">Sprich dein Weckwort 3–8 Mal aus unterschiedlichen Entfernungen ein.
      Nur Klangmerkmale werden lokal gespeichert.</p>
    <p>{examples} von 8 Beispielen aufgenommen</p>
    {examples>0&&<ul className="wake-words" aria-label="Weckwort-Beispiele">
      {Array.from({length:examples},(_,index)=><li key={index}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
          <path d="M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4"/>
        </svg>
        <button type="button" disabled={busy} aria-label={`Beispiel ${index+1} löschen`} onClick={()=>void removeExample(index)}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>
          </svg>
        </button>
      </li>)}
    </ul>}
    <div className="actions">
      <button type="button" disabled={busy||examples>=8} onClick={()=>void capture(false)}>Beispiel aufnehmen</button>
      <button type="button" disabled={busy||examples<3} onClick={()=>void capture(true)}>Erkennung testen</button>
      <button type="button" disabled={busy||examples<3||negatives>=8} onClick={()=>void capture(false,true)}>Gegenbeispiel aufnehmen</button>
      {negatives>0&&<button type="button" disabled={busy} onClick={()=>void save({name,threshold,enabled,clearNegatives:true}).catch(e=>setError(e.message))}>Gegenbeispiele löschen ({negatives})</button>}
      {request.current&&<button type="button" onClick={()=>request.current?.abort()}>Aufnahme abbrechen</button>}
    </div>
    <p className="muted">Bei Fehlalarmen nimm das verwechselte Wort als Gegenbeispiel auf, höchstens acht verschiedene. Sag dabei nicht das Weckwort. Teste danach beides. Der Test löst keinen Befehl aus. Ein höherer Wert macht die Erkennung strenger.</p>
    <SettingsForm className="trained-wake-form" key={`${name}/${threshold}/${enabled}`} save={async ()=>{
      if(settings.enabled&&!settings.name.trim())throw Error('Bitte gib einen Namen für das trainierte Weckwort ein.');
      await save(settings);
    }}>
      <label className="trained-wake-field"><span>Name des Weckworts</span>
        <input name="name" type="text" placeholder="Alf.E" maxLength={80} value={settings.name} disabled={busy}
          onChange={event=>setSettings({...settings,name:event.target.value})}/>
      </label>
      <label className="trained-wake-field"><span>Erkennungsschwelle: {settings.threshold}</span>
        <input name="threshold" type="range" min={45} max={95} value={settings.threshold} disabled={busy}
          onChange={event=>setSettings({...settings,threshold:Number(event.target.value)})}/>
      </label>
      {scores.length>0&&<ul aria-label="Letzte Tests, neueste zuerst">
        {scores.map((score,index)=><li key={index}>{score} / 100 · {score>=settings.threshold?'Treffer':'Kein Treffer'}</li>)}
      </ul>}
      <label className="setting-row"><span>Trainiertes Weckwort zusätzlich aktivieren</span>
        <input name="enabled" type="checkbox" checked={settings.enabled} disabled={busy||examples<3}
          onChange={event=>setSettings({...settings,enabled:event.target.checked})}/>
      </label>
    </SettingsForm>
    {(phase||message)&&<p role="status">{phase||message}</p>}
    {error&&<p role="alert" className="wake-error">{error}</p>}
  </details>;
}
