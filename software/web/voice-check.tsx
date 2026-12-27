import React,{useEffect,useRef,useState} from 'react';
import type {VoiceStatus} from './voice-history.tsx';
import {voiceCaptureEvents} from './wake-word-dialog.tsx';

export const voiceNames={chirps:'Piepsen',studio:'Eigene Stimme · Stimmstudio · lokal',fips:'Fips · hell und verspielt · lokal',piper:'Piper · Kerstin · lokal',nova:'OpenAI · Nova',coral:'OpenAI · Coral',eleven:'ElevenLabs · Flash'};

export function VoiceCheck({voice,volume,connected,activity,testSpeaker}:{voice:VoiceStatus;volume:number|null;
  connected:boolean;activity:string;testSpeaker:(cue:boolean)=>Promise<unknown>}){
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const capture=useRef<AbortController|null>(null);
  useEffect(()=>()=>capture.current?.abort(),[]);
  const pet=voice.pet;
  if(!pet)return null;
  const words=[...voice.words,...(voice.trainedWake?.enabled?[voice.trainedWake.name]:[])];
  const mic=!connected?'Verbindung unterbrochen':!voice.available?'Sprachdienst fehlt · XPLORER_VOICE=1 auf dem Pi setzen':
    !voice.enabled?'Aus · „Auf Weckwörter hören“ aktivieren':pet.deep?'Tiefstandby · Roboter aufwecken':
    !words.length?'Bitte ein Weckwort einrichten':activity==='playing'?'Wiedergabe läuft':activity==='listening'?'Mikrofontest läuft':
    !voice.ready?'Warte auf Mikrofon …':voice.phase==='follow'?'Hört ohne Weckwort zu':voice.phase==='capturing'?'Hört zu …':
    voice.phase==='transcribing'?'Verarbeitet Sprache …':`Hört auf „${words.join('“, „')}“`;
  const cloud=voice.transcriptionMode==='openai';
  const activeRouter=pet.router&&pet.routerReady;
  const last=voice.lastEvent;
  const unavailable=!connected||busy||!!activity||voice.phase!=='idle';
  const test=async(kind:'mic'|'cue'|'speech')=>{
    setBusy(true);setError(false);
    try{
      if(kind==='mic'){
        setMessage('Mikrofon startet …');
        const request=new AbortController();
        capture.current=request;
        for await(const event of voiceCaptureEvents<{type:string;text?:string}>('/api/voice/capture',request.signal)){
          if(event.type==='ready')setMessage('Jetzt „Wie geht es dir?“ sagen. Der Test bleibt lokal und führt keine Befehle aus.');
          if(event.type==='error')throw Error('Mikrofon nicht verfügbar. USB-Verbindung prüfen.');
          if(event.type==='transcript'){
            if(!event.text?.trim())throw Error('Keine Sprache erkannt. Bitte näher am Mikrofon wiederholen.');
            setMessage(`Lokal erkannt: „${event.text}“`);return;
          }
        }
        throw Error('Mikrofontest unterbrochen.');
      }
      setMessage('Wiedergabe am Roboter …');
      await testSpeaker(kind==='cue');
      setMessage('Wiedergabe beendet. Nichts gehört? Lautstärke oben und USB-Lautsprecher prüfen.');
    }catch(e){setError(true);setMessage((e as Error).message);}
    finally{capture.current=null;setBusy(false);}
  };
  const row=(name:string,text:string,ok:boolean)=><div data-ok={ok}><dt>{name}</dt><dd>{text}</dd></div>;
  return <section className="voice-check" aria-label="Sprachcheck">
    <h3>Sprachcheck</h3>
    <dl>
      {row('Mikrofon',mic,connected&&voice.enabled&&voice.ready&&!!words.length&&!pet.deep)}
      {row('Spracherkennung',cloud&&voice.cloudAvailable?`Vosk lokal + OpenAI (${voice.cloudModel})`:
        cloud?'Vosk lokal · OpenAI-Schlüssel fehlt':'Vosk · lokal',voice.available&&(!cloud||voice.cloudAvailable)&&!voice.cloudTest?.error)}
      {row('Gespräche',pet.chatModel?`Pi-Chat · ${pet.chatModel}`:'Pi-Chat fehlt · Modell und Anmeldung im Pi-Terminal prüfen',!!pet.chatModel)}
      {pet.follow&&row('Rückfragen',pet.followCloud&&cloud&&voice.cloudAvailable?`OpenAI · ${voice.cloudModel}`:'Vosk · lokal',true)}
      {row('Lautsprecher',volume===0?'Stumm · Lautstärke oben erhöhen':!pet.speechEnabled?'Nur Reaktionen':!pet.voices.includes(pet.voice)?'Stimme fehlt · andere Stimme wählen':
        `${voiceNames[pet.voice]}${volume===null?'':` · ${volume} %`}`,volume!==0&&(!pet.speechEnabled||pet.voices.includes(pet.voice)))}
      {row('OpenRouter',activeRouter?`Aktiv · ${pet.model}`:pet.router?'Schlüssel fehlt · Pi-Chat übernimmt':
        pet.routerReady?'Optional · eingerichtet, ausgeschaltet':'Optional · kein Schlüssel erforderlich',!pet.router||activeRouter)}
    </dl>
    <p className="muted">Weckton und lokale Befehle funktionieren ohne API-Schlüssel. OpenRouter ist nur für zusätzliche Kurzantworten da.</p>
    {last&&<p role="status">{new Date(last.at).toLocaleTimeString()} · {last.word&&`„${last.word}“ · `}
      {last.type==='empty'?'Nach dem Weckwort keine Sprache erkannt.':last.type==='wake'?'Weckwort erkannt':
        `Sprache erkannt · ${last.source==='fallback'?'OpenAI fehlgeschlagen, lokal erkannt':last.source==='openai'?'OpenAI':'lokal'}`}</p>}
    {pet.error&&<p role="alert">{pet.error}</p>}
    {pet.confidence!=null&&<small>Letzter Weckwort-Treffer: {pet.confidence}/100</small>}
    {pet.timing&&<p className="muted">{pet.timing.route} · {pet.timing.ms} ms ab lokaler Transkription bis zur Entscheidung</p>}
    <div className="actions">
      <button type="button" disabled={unavailable||!voice.available} onClick={()=>void test('mic')}>Mikrofon testen</button>
      <button type="button" disabled={unavailable||volume===0} onClick={()=>void test('cue')}>Weckton testen</button>
      <button type="button" disabled={unavailable||volume===0} onClick={()=>void test('speech')}>{pet.speechEnabled?'Stimme am Roboter testen':'Reaktion testen'}</button>
    </div>
    {message&&<p role={error?'alert':'status'}>{message}</p>}
    <details><summary>Was muss ich wo einrichten?</summary>
      <p><strong>Mikrofon und Weckwörter:</strong> Mikrofon aktivieren und Weckwort trainieren. Unter „Spracherkennung“ lässt sich der optionale OpenAI-Schlüssel testen.</p>
      <p><strong>Gespräche und Rückfragen:</strong> Optional einen OpenRouter-Schlüssel für Kurzantworten hinterlegen.</p>
      <p><strong>Weitere Stimmen:</strong> Der Schlüssel für die Transkription gilt nur dafür. Für Nova und Coral braucht der Pi <code>OPENAI_API_KEY</code>, für ElevenLabs <code>ELEVENLABS_API_KEY</code> und <code>XPLORER_ELEVEN_VOICE</code>.</p>
      <p>Diese Variablen in <code>~/.config/xplorer/web.env</code> auf dem Pi setzen und <code>sudo systemctl restart xplorer-web</code> ausführen. Cloud-Dienste können Kosten verursachen.</p>
    </details>
  </section>;
}
