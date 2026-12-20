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
  const pending=useRef(false);
  const current=useRef({api,onGrid});
  useEffect(()=>{current.current={api,onGrid};},[api,onGrid]);
  useEffect(()=>{
    if(!recording||!enabled||!canCapture)return;
    onRecordingChange?.(true);
    return ()=>onRecordingChange?.(false);
  },[recording,enabled,canCapture,onRecordingChange]);

  async function capture(previousSlot?:string,replace?:string,automatic=false){
    if(pending.current)return null;
    pending.current=true;
    try {
      const {frame,grid,waitingForPose}=await current.current.api<{frame:MapTexture|null;grid?:Grid;waitingForPose?:boolean}>(
        'map/camera-sample',{revision,floor,previousSlot,replace,recording:automatic});
      setWaiting(Boolean(waitingForPose));
      if(grid)current.current.onGrid?.(grid);
      if(frame)refreshMapTextures(target);
      return frame;
    } finally {pending.current=false;}
  }

  useEffect(()=>{
    if(!enabled||!canCapture){setRecording(false);return;}
    if(!recording)return;
    let active=true,previousSlot:string|undefined,timer:ReturnType<typeof setTimeout>;
    async function tick(){
      try {
        const frame=await capture(previousSlot,undefined,true);
        if(frame)previousSlot=frame.slot;
      } catch(error) {
        if(active){setError((error as Error).message);setRecording(false);}
        return;
      }
      if(active)timer=setTimeout(tick,1800);
    }
    void tick();
    return ()=>{active=false;clearTimeout(timer);};
  },[enabled,canCapture,recording,target,revision,floor]);

  async function edit(action:()=>Promise<unknown>){
    setBusy(true);setError('');
    try {await action();}
    catch(error){setError((error as Error).message);}
    finally {setBusy(false);}
  }

  return <section aria-label="Kameratexturen">
    <div className="map-actions">
      <button disabled={!enabled||!canCapture||busy} aria-pressed={recording} onClick={()=>{
        setError('');setRecording(value=>!value);
      }}>{recording?'Texturaufnahme stoppen':'Texturaufnahme starten'}</button>
      <button disabled={!enabled||!canCapture||recording||busy} onClick={()=>void edit(()=>capture())}>Einzelbild aufnehmen</button>
      <small role="status">{frames.length} Kamerapositionen{recording?(waiting?' · Warte auf eine passende Roboterposition':' · Aufnahme läuft'):''}</small>
    </div>
    <small>{canCapture?'Fahre langsam durch den Raum. Neue Bilder aktualisieren die 3D-Karte.':'Für neue Aufnahmen muss diese Karte aktiv sein.'}
      {floor?' Die Bilder werden mit „Aufnahme übernehmen“ gespeichert.':''}</small>
    {error&&<p role="alert">{error}</p>}
    {recording&&children}
    {frames.length>0&&<details>
      <summary>Texturaufnahmen bearbeiten</summary>
      <ul>{[...frames].sort((a,b)=>b.receivedAt-a.receivedAt).map(frame=><li key={frame.id}>
        <a href={textureImage(target,frame.id)} target="_blank" rel="noreferrer">
          Aufnahme {new Date(frame.receivedAt).toLocaleTimeString('de-DE')} ({frame.pose.x.toFixed(1)}, {frame.pose.y.toFixed(1)} m)
        </a>{' '}
        {!floor&&<button disabled={!enabled||!canCapture||recording||busy} onClick={()=>void edit(()=>capture(undefined,frame.id))}>Neu aufnehmen</button>}{' '}
        <button disabled={!enabled||recording||busy} onClick={()=>void edit(async()=>{
          await api('map/textures/remove',{revision:target,id:frame.id});refreshMapTextures(target);
        })}>Entfernen</button>
      </li>)}</ul>
    </details>}
  </section>;
}
