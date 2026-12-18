import {lazy,Suspense,useEffect,useState,type ReactNode} from 'react';
import type {Robot} from '../server/robot.ts';
import type {Revision} from '../server/schema.ts';
import './easy.css';
import {mood,thought} from '../mood.ts';
const Map3D=lazy(()=>import('./map-3d.tsx'));
const icons={home:'M3 10 12 3l9 7v11h-7v-7h-4v7H3Z',desk:'M3 4h18v12H3zM12 16v4m-5 0h10',food:'M4 3v6q3 4 6 0V3M7 3v18M19 21V3q-5 3-5 10h5',sofa:'M5 11V7q0-3 3-3h8q3 0 3 3v4M3 18v-6a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v6H3zm2 0v2m14-2v2',door:'M5 21V3h14v18M3 21h18m-6-9h1',camera:'M2 7h5l2-3h6l2 3h5v13H2zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',drive:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 11h18M12 11v10',water:'M12 3Q5 12 5 15a7 7 0 0 0 14 0Q19 12 12 3Z'};
function icon(key:keyof typeof icons){return <svg aria-hidden width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round"><path d={icons[key]}/></svg>}
function roomIcon(name:string){return icon(/büro|arbeit/i.test(name)?'desk':/küche|esszimmer/i.test(name)?'food':/wohn/i.test(name)?'sofa':/bad|toilette/i.test(name)?'water':/flur|kammer/i.test(name)?'door':'home')}
export function Easy({lowBattery,state,api,connected,menu,battery,ready,controls,canDrive}:{lowBattery:number;state:ReturnType<Robot['state']>|null;api:<T>(path:string,body?:unknown)=>Promise<T>;connected:boolean;menu:ReactNode;battery:ReactNode;ready:boolean;controls:ReactNode;canDrive:boolean}){
  const [map,setMap]=useState<Revision|null>(null);
  const [tab,setTab]=useState('Räume');
  const [error,setError]=useState('');
  const [pending,setPending]=useState(false);
  const [camera,setCamera]=useState('');
  const revision=state?.revision;
  useEffect(()=>{
    if(!connected||!revision)return;
    let current=true;
    api<Revision>('revision/'+revision).then(value=>{if(current){setMap(value);setError('')}}).catch(()=>{if(current){setMap(null);setError('Karte nicht verfügbar.')}});
    return ()=>{current=false};
  },[api,revision,connected,state?.mapUpdates]);
  const rooms=map?.annotations.filter(a=>a.kind==='room')??[];
  const job=state?.job;
  const busy=job&&(job.status==='running'||job.status==='paused');
  const trip=busy&&['navigate-to','navigate-point'].includes(job.action)?job:null;
  const pose=connected?state?.pose:null;
  const enabled=!!pose&&ready&&!busy&&!pending;
  async function send(path:string,body:unknown){
    setError('');setPending(true);
    try{await api(path,body)}catch{setError('Befehl nicht bestätigt. Bitte Status prüfen.')}finally{setPending(false)}
  }
  const status=!connected?'Offline':trip?trip.status==='paused'?'Pausiert':'Unterwegs':busy?'Beschäftigt':!revision?'Keine aktive Karte':!pose?'Position unbekannt':!ready?'Fahren nicht verfügbar':'Bereit';
  return <div className="easy"><div className="easy-shell">
    <div className="easy-head">{menu}<div className="easy-title"><strong>XPlorer</strong><div><i style={{background:connected?'#21b284':'#aaa'}}/>{status} · {state?.floor?.replace(/_v\d+$/i,'')??'–'}</div></div>
      {battery}</div>
    {trip&&<button className="easy-stop" disabled={!connected} onClick={()=>void send('navigation/control',{id:trip.id,action:'cancel'})}>■ Fahrt stoppen</button>}
    {error&&<div role="alert">{error}</div>}
    <div className="easy-stage">
      {tab!=='Räume'&&<>{camera!=='failed'&&connected&&<img alt="Livebild" src="/api/camera" onLoad={()=>setCamera('live')} onError={()=>setCamera('failed')}/>}{camera!=='live'&&<span>{camera==='failed'?'Kamera offline':'Verbinde …'}</span>}</>}
      <div className={tab==='Räume'?'easy-map':'easy-map mini'}>{map?<Suspense fallback={null}><Map3D compact light overview onPoint={enabled&&tab==='Räume'&&map.id===revision?point=>{
        if(window.confirm('Hierhin navigieren?'))void send('command/navigate-point',{revision,...point});
      }:undefined} map={map} pose={pose??null} route={trip?.route?.revision===revision?trip?.route?.points:undefined}/></Suspense>:status}</div>
    </div>
    {tab==='Räume'?<>{connected&&state&&<div role="status" style={{margin:'12px 3px 0',fontSize:14}}>{job?.status==='blocked'&&job.detail?job.detail:thought(mood(state,lowBattery),new Date().getHours())}</div>}{enabled&&<p>Für ein Ziel die Karte lange drücken.</p>}<h2>Raumnavigation</h2><div className="easy-rooms">{rooms.map(room=><button key={room.name} disabled={!enabled} onClick={()=>{if(window.confirm(`Nach „${room.name}“ fahren?`))void send('command/navigate-point',{revision,x:room.arrival.x,y:room.arrival.y})}}>{roomIcon(room.name)}{room.name}</button>)}</div>{map&&!rooms.length&&'Keine Räume hinterlegt.'}</>:tab==='Steuern'?canDrive&&camera==='live'?controls:<p>Manuelle Steuerung benötigt Fernsteuerungsmodus und Livebild.</p>:null}
    <div className="easy-tabs">{['Räume','Kamera','Steuern'].map((name,i)=><button key={name} aria-pressed={tab===name} onClick={()=>{if(tab==='Räume')setCamera('');setTab(name)}}>{icon(i===0?'home':i===1?'camera':'drive')}{name}</button>)}</div>
  </div></div>
}
