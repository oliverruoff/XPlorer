import {useEffect,useRef,useState,type ReactNode} from 'react';
import type {Grid,MapTexture} from '../server/schema.ts';
import {refreshMapTextures,textureImage,useMapTextures} from './map-textures.ts';

type Props={
  api:<T>(path:string,body?:unknown)=>Promise<T>;
  target:string;revision:string|null;floor:string|null;enabled:boolean;canCapture:boolean;
  onGrid?:(grid:Grid)=>void;
  onRecordingChange?:(recording:boolean)=>void;
  children?:ReactNode;
};

export function TextureRecording({api,target,revision,floor,enabled,canCapture,onGrid,onRecordingChange,children}:Props){
  const frames=useMapTextures(target);
  const [recording,setRecording]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [waiting,setWaiting]=useState(false);
  const [automatic,setAutomatic]=useState(false);
  const pending=useRef(false);
  const shutter=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!recording||!enabled||!canCapture)return;
    onRecordingChange?.(true);
    return ()=>onRecordingChange?.(false);
  },[recording,enabled,canCapture,onRecordingChange]);

  async function capture(replace?:string,previousSlot?:string){
    if(pending.current)return null;
    pending.current=true;
    try {
      const {frame,grid,waitingForPose}=await api<{frame:MapTexture|null;grid?:Grid;waitingForPose?:boolean}>(
        'map/camera-sample',{revision,floor,replace,previousSlot,recording:recording||automatic});
      setWaiting(Boolean(waitingForPose));
      if(grid)onGrid?.(grid);
      if(frame)refreshMapTextures(target);
      return frame;
    } finally {pending.current=false;}
  }

  useEffect(()=>{
    if(!enabled||!canCapture){setRecording(false);return;}
    function keydown(event:KeyboardEvent){
      if(event.defaultPrevented||event.repeat||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.key.toLowerCase()!=='t')return;
      if(event.target instanceof HTMLElement&&(event.target.isContentEditable||event.target.closest('input,textarea,select')))return;
      event.preventDefault();
      shutter.current?.click();
    }
    window.addEventListener('keydown',keydown);
    return ()=>window.removeEventListener('keydown',keydown);
  },[enabled,canCapture]);

  const latestCapture=useRef(capture);
  useEffect(()=>{latestCapture.current=capture;});
  useEffect(()=>{
    if(!enabled||!canCapture){setAutomatic(false);return;}
    if(!automatic)return;
    let active=true,previousSlot:string|undefined,timer:ReturnType<typeof setTimeout>;
    async function tick(){
      try {
        const frame=await latestCapture.current(undefined,previousSlot);
        if(frame)previousSlot=frame.slot;
      } catch(error){
        if(active){setError((error as Error).message);setAutomatic(false);}
        return;
      }
      if(active)timer=setTimeout(tick,1800);
    }
    void tick();
    return ()=>{active=false;clearTimeout(timer);};
  },[automatic,enabled,canCapture,target,revision,floor]);

  async function edit(action:()=>Promise<unknown>){
    setBusy(true);setError('');
    try {await action();}
    catch(error){setError((error as Error).message);}
    finally {setBusy(false);}
  }

  return <section aria-label="Kameratexturen">
    <div className="map-actions">
      {canCapture&&<><button disabled={!enabled||busy} aria-pressed={recording} onClick={()=>{
        setError('');setWaiting(false);setRecording(value=>!value);
      }}>{recording?'Fahransicht schließen':'Fahransicht öffnen'}</button>
      <button ref={shutter} aria-keyshortcuts="T" disabled={!enabled||busy} onClick={()=>void edit(()=>capture())}>Textur aufnehmen (T)</button>
      <label><input type="checkbox" checked={automatic} disabled={!enabled||busy}
        onChange={event=>{setError('');setWaiting(false);setAutomatic(event.target.checked);}}/> Automatische Texturaufnahme</label></>}
      <small role="status">{frames.length===0?'Keine Kamerabilder gespeichert':frames.length===1?'1 Kamerabild gespeichert':`${frames.length} Kamerabilder gespeichert`}{waiting&&canCapture?(automatic?' · Warte auf Roboterposition':' · Keine Position erkannt. Bitte erneut auslösen.'):''}</small>
    </div>
    <small>{!canCapture?'Wähle „Als aktive Karte festlegen“, um hier neue Kamerabilder aufzunehmen.':automatic?'Automatische Aufnahme läuft. Fahre langsam durch den Raum.':'Öffne die Fahransicht, um Kamera und Fahrsteuerung zu sehen. Drücke T für ein einzelnes Kamerabild.'}
      {floor?' Die Bilder werden mit „Aufnahme übernehmen“ gespeichert.':''}</small>
    {error&&<p role="alert">{error}</p>}
    {recording&&children}
    {frames.length>0&&<details>
      <summary>Gespeicherte Kamerabilder ansehen und bearbeiten</summary>
      <ul>{[...frames].sort((a,b)=>b.receivedAt-a.receivedAt).map(frame=><li key={frame.id}>
        <a href={textureImage(target,frame.id)} target="_blank" rel="noreferrer">
          Aufnahme {new Date(frame.receivedAt).toLocaleTimeString('de-DE')} ({frame.pose.x.toFixed(1)}, {frame.pose.y.toFixed(1)} m)
        </a>{' '}
        {!floor&&canCapture&&<button disabled={!enabled||recording||automatic||busy} onClick={()=>void edit(()=>capture(frame.id))}>Neu aufnehmen</button>}{' '}
        <button disabled={!enabled||recording||automatic||busy} onClick={()=>void edit(async()=>{
          await api('map/textures/remove',{revision:target,id:frame.id});refreshMapTextures(target);
        })}>Entfernen</button>
      </li>)}</ul>
    </details>}
  </section>;
}
