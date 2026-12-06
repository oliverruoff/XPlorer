/// <reference types="vite/client" />
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {Annotation,CompanionSettings,Grid,Mode,Pose,Revision} from '../server/schema.ts';
import type {Robot} from '../server/robot.ts';
import {soundCues,type SoundCue} from '../server/media-schema.ts';
import {pose,annotation,defaultCompanion} from '../server/schema.ts';
import '@fontsource-variable/roboto/wght.css';
import './style.css';
import mascot from './assets/xplorer-mascot.png';
import {LidarView} from './live-sensors.tsx';
import {PiTerminal} from './pi-terminal.tsx';
import {ImuChart} from './imu-chart.tsx';
import {VoiceHistory,wakeStatus,type VoiceStatus} from './voice-history.tsx';
import {WakeWordDialog} from './wake-word-dialog.tsx';
import type {VoiceTurn} from '../server/voice-log.ts';
import type {ImuSample,ScanSample} from '../server/hardware.ts';

type State=ReturnType<Robot['state']>&{piTerminal?:boolean;imu?:ImuSample|null;imuRest?:[number,number,number]|null;systemPower?:boolean};

function BatteryIndicator({telemetry,estimated}:{telemetry:State['telemetry']|null;estimated:boolean}) {
  const value=telemetry?.battery??null;
  const minutes=telemetry?.remainingMinutes??null;
  const label=value===null?'Battery: no live data':`Battery: ${estimated?'approximately ':''}${value}%`;
  const duration=minutes===null?null:minutes===0?'< 5 min':minutes<60?`${minutes} min`:
    `${Math.floor(minutes/60)} h${minutes%60?` ${minutes%60} min`:''}`;
  const detail=duration?`${duration} remaining at the current load`:
    value===null?'Waiting for live battery data':
    telemetry?.dischargeAmps==null?'No measurable discharge':telemetry?.capacityAh==null?'Pack capacity unknown':'Calculating from recent load';
  return <div className="battery-tooltip">
    <div className="header-battery" role="img" aria-label={label} aria-describedby="battery-runtime" tabIndex={0}>
      <span className="battery-fill" aria-hidden="true" style={{width:`${value??0}%`}}/>
      <span className="battery-value" aria-hidden="true">{value===null?'—':`${estimated?'≈':''}${value}%`}</span>
    </div>
    <div className="battery-runtime" id="battery-runtime" role="tooltip">
      <strong>Estimated runtime</strong><span>{detail}</span>
      {telemetry?.dischargeAmps!=null&&<span>{telemetry.dischargeAmps.toFixed(2)} A average discharge</span>}
      {estimated&&telemetry?.capacityAh==null&&<span>Set pack capacity in Settings.</span>}
    </div>
  </div>;
}
type View='Overview'|'Map'|'Drive'|'Sounds'|'Sensors'|'Pi terminal'|'Settings'|'Logs';
type VoiceSettings=VoiceStatus;
type VoicePage={turns:VoiceTurn[];next:number|null};

type MediaItem={id:string;kind:'photo'|'audio';seconds?:number};
type MediaCapabilities={camera:boolean;microphone:boolean;speaker:boolean;simulated:boolean;localTranscription:boolean};
type Floor={name:string;active:string|null};
type Point={x:number;y:number};
const heading=(p:Point)=>({...p,heading:0});
async function api<T=unknown>(path:string,body?:unknown):Promise<T> {
  const response=await fetch('/api/'+path,body===undefined?undefined:{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const result=await response.json();
  if(!response.ok) throw new Error(result.error||response.statusText);
  return result as T;
}

function MapView({map,grid,robot,points,click,theme}:{map:Revision|null;grid:Grid|null;robot:Pose|null;points:Point[];click:(p:Point)=>void;theme:string|null}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const surface=map?.grid??grid;
  useEffect(()=>{
    const ctx=canvas.current?.getContext('2d');
    if(!ctx||!surface) return;
    const {width,height,resolution,origin,cells}=surface;
    const scale=8;
    const x=(value:number)=>(value-origin.x)/resolution*scale;
    const y=(value:number)=>(height-(value-origin.y)/resolution)*scale;
    const palette=getComputedStyle(canvas.current!);
    const free=palette.getPropertyValue('--map-free');
    const unknown=palette.getPropertyValue('--map-unknown');
    const wall=palette.getPropertyValue('--map-wall');
    for(let i=0;i<cells.length;i++) {
      ctx.fillStyle=cells[i]===0?free:cells[i]<0?unknown:wall;
      ctx.fillRect(i%width*scale,(height-1-Math.floor(i/width))*scale,scale,scale);
    }
    const poly=(vertices:Point[],close:boolean)=>{
      if(!vertices.length) return;
      ctx.beginPath();
      vertices.forEach((v,i)=>i?ctx.lineTo(x(v.x),y(v.y)):ctx.moveTo(x(v.x),y(v.y)));
      if(close) ctx.closePath();
      if(close) ctx.fill();
      ctx.stroke();
    };
    for(const entry of map?.annotations??[]) {
      ctx.strokeStyle=entry.kind==='keep-out'?'#737373':wall;
      ctx.fillStyle=entry.kind==='keep-out'?'#73737365':'#85858528';
      const p=entry.kind==='room'?entry.arrival:entry.kind==='poi'?entry.center:entry.kind==='pose'?entry.pose:entry.kind==='dock'?entry.approach:null;
      if(entry.kind==='room'||entry.kind==='keep-out') poly(entry.vertices,true);
      if(entry.kind==='poi') {
        ctx.beginPath();ctx.arc(x(entry.center.x),y(entry.center.y),entry.radius/resolution*scale,0,Math.PI*2);ctx.fill();ctx.stroke();
      }
      if(p) {
        ctx.fillStyle=wall;
        ctx.fillRect(x(p.x)-2,y(p.y)-2,4,4);
        ctx.font='12px system-ui';
        ctx.fillText(entry.name,x(p.x)+6,y(p.y)-5);
      }
    }
    ctx.strokeStyle=wall;ctx.fillStyle=wall;
    poly(points,false);
    for(const p of points) ctx.fillRect(x(p.x)-3,y(p.y)-3,6,6);
    if(robot) {
      ctx.strokeStyle=wall;ctx.fillStyle=wall;
      ctx.beginPath();ctx.arc(x(robot.x),y(robot.y),5,0,Math.PI*2);ctx.fill();
      poly([robot,{x:robot.x+.23*Math.cos(robot.heading),y:robot.y+.23*Math.sin(robot.heading)}],false);
    }
  },[surface,map,robot,points,theme]);
  if(!surface) return <p className="empty">Select a floor and start map setup.</p>;
  return <canvas aria-label="Occupancy grid and map annotations" ref={canvas} width={surface.width*8} height={surface.height*8} onClick={event=>{
    const rect=event.currentTarget.getBoundingClientRect();
    click({x:surface.origin.x+(event.clientX-rect.left)/rect.width*surface.width*surface.resolution,
      y:surface.origin.y+(1-(event.clientY-rect.top)/rect.height)*surface.height*surface.resolution});
  }}/>;
}

function App() {
  const [state,setState]=useState<State|null>(null);
  const [token,setToken]=useState('');
  const [loggedIn,setLoggedIn]=useState<boolean|null>(null);
  const [connected,setConnected]=useState(false);
  const [systemPower,setSystemPower]=useState(false);
  const [powerPending,setPowerPending]=useState(false);
  const [notice,setNoticeState]=useState({text:'',error:false});
  const setNotice=(text:string,error=false)=>setNoticeState({text,error});
  const [floors,setFloors]=useState<Floor[]>([]);
  const [floor,setFloor]=useState('');
  const [newFloor,setNewFloor]=useState('');
  const [revisions,setRevisions]=useState<{id:string;created:number}[]>([]);
  const [map,setMap]=useState<Revision|null>(null);
  const [grid,setGrid]=useState<Grid|null>(null);
  const [kind,setKind]=useState<Annotation['kind']>('room');
  const [label,setLabel]=useState('');
  const [points,setPoints]=useState<Point[]>([]);
  const [prompt,setPrompt]=useState('');
  const [chat,setChat]=useState<{role:string;text:string;id?:number}[]>([]);
  const [voice,setVoice]=useState<VoiceSettings|null>(null);
  const [voicePending,setVoicePending]=useState(false);
  const [view,setView]=useState<View>('Overview');
  const [mobileChat,setMobileChat]=useState(false);
  const [capacityDraft,setCapacityDraft]=useState<string|null>(null);
  const [logs,setLogs]=useState<VoicePage>({turns:[],next:null});
  const [logError,setLogError]=useState('');
  const menu=useRef<HTMLDetailsElement>(null);
  const messageList=useRef<HTMLDivElement>(null);
  const streamingReply=useRef<number|null>(null);
  const replyId=useRef(0);
  const [heardMood,setHeardMood]=useState<SoundCue|null>(null);
  const [media,setMedia]=useState<MediaItem[]>([]);
  const [mediaCaps,setMediaCaps]=useState<MediaCapabilities|null>(null);
  const [mediaActivity,setMediaActivity]=useState('');
  const [recordSeconds,setRecordSeconds]=useState(3);
  const [transcript,setTranscript]=useState('');
  const preview=useRef<HTMLAudioElement|null>(null);
  const [wake,setWake]=useState('');
  const [wakeFeedback,setWakeFeedback]=useState<{text:string;error?:boolean}|null>(null);
  const [companion,setCompanion]=useState<CompanionSettings>(defaultCompanion);
  const [camera,setCamera]=useState(true);
  const [cameraReady,setCameraReady]=useState(false);
  const [scan,setScan]=useState<ScanSample|null>(null);
  const [theme,setTheme]=useState(()=>localStorage.getItem('xplorer-theme'));
  const [speakerVolume,setSpeakerVolume]=useState<number|null>(null);
  const [speakerDraft,setSpeakerDraft]=useState<number|null>(null);
  const ws=useRef<WebSocket|null>(null);
  const repeat=useRef<ReturnType<typeof setInterval>|null>(null);
  useEffect(()=>{
    document.documentElement.dataset.theme=theme??'system';
    if(theme) localStorage.setItem('xplorer-theme',theme);
  },[theme]);
  useLayoutEffect(()=>{
    const list=messageList.current;
    if(list&&list.scrollHeight>list.clientHeight) list.scrollTop=list.scrollHeight;
  },[chat,view,mobileChat]);
  const activeFloor=floors.find(row=>row.name===floor);
  const refreshMedia=async()=>setMedia(await api<MediaItem[]>('media/list-media',{}));
  const loadLogs=async(before?:number)=>{
    try {
      const page=await api<VoicePage>('logs/voice'+(before?'?before='+before:''));
      setLogs(old=>before?{turns:[...old.turns,...page.turns.filter(turn=>!old.turns.some(previous=>previous.id===turn.id))],next:page.next}:
        {turns:[...page.turns,...old.turns.filter(turn=>turn.id<(page.turns.at(-1)?.id??0))],next:old.turns.length>50?old.next:page.next});
      setLogError('');
    } catch(error) {
      const message=(error as Error).message;
      setLogError(message);
      setLogs({turns:[],next:null});
    }
  };
  useEffect(()=>{
    if(view!=='Logs'||!loggedIn) return;
    void loadLogs();
    const timer=setInterval(()=>void loadLogs(),1000);
    return ()=>clearInterval(timer);
  },[view,loggedIn]);
  const navigate=(destination:View)=>{
    preview.current?.pause();
    setView(destination);
    setNotice('');
    if(menu.current) menu.current.open=false;
    window.scrollTo(0,0);
  };
  const updateWakeWord=async(action:'add'|'remove',value:string)=>{
    const word=value.trim().replace(/\s+/g,' ');
    const existing=voice?.words.find(item=>item.toLowerCase()===word.toLowerCase());
    if(action==='add'&&existing) {
      setWakeFeedback({text:`“${existing}” is already in the list.`});
      return;
    }
    setVoicePending(true);
    setWakeFeedback({text:action==='add'?`Checking “${word}”…`:`Removing “${word}”…`});
    try {
      const updated=await api<VoiceSettings>('voice/words',{action,word,language:voice?.language});
      setVoice(updated);
      if(action==='add') setWake('');
      setWakeFeedback({text:action==='add'?`Added “${word}”.`:`Removed “${word}”.`});
    } catch(error) {
      setWakeFeedback({text:(error as Error).message,error:true});
    } finally {setVoicePending(false);}
  };
  const refreshVoice=async()=>setVoice(await api<NonNullable<typeof voice>>('voice'));
  const loadFloors=async()=>{const result=await api<Floor[]>('floors');setFloors(result);setFloor(old=>old||result[0]?.name||'');};
  const run=async(action:()=>Promise<unknown>)=>{try {setNotice('');await action();}catch(error){setNotice(String((error as Error).message),true);}};
  const requestPower=async(action:'poweroff'|'reboot')=>{
    const restart=action==='reboot';
    if(!window.confirm(restart?'Restart XPlorer now?':'Shut down the Raspberry Pi now? Use the main switch to disconnect power.')) return;
    setPowerPending(true);
    await run(async()=>{
      try {
        await api('system-power',{action});
        setNotice(restart?'XPlorer is restarting.':'XPlorer is shutting down.');
      } catch(error) {
        setPowerPending(false);
        throw error;
      }
    });
  };
  useEffect(()=>{
    if(speakerDraft===null) return;
    let active=true;
    const timer=setTimeout(()=>void api<{percent:number}>('speaker-volume',{percent:speakerDraft}).then(result=>{
      if(active) {setSpeakerVolume(result.percent);setSpeakerDraft(null);}
    },error=>{
      if(active) {setSpeakerDraft(null);setNotice(error.message,true);}
    }),250);
    return ()=>{active=false;clearTimeout(timer);};
  },[speakerDraft]);
  const send=(linear:number,angular:number)=>{
    if(ws.current?.readyState===WebSocket.OPEN) ws.current.send(JSON.stringify({linear,angular}));
  };
  const release=()=>{if(!repeat.current) return;clearInterval(repeat.current);repeat.current=null;send(0,0);};
  const hold=(linear:number,angular:number)=>{release();send(linear,angular);repeat.current=setInterval(()=>send(linear,angular),75);};

  useEffect(()=>{void api<State>('state').then(value=>{setState(value);setSystemPower(value.systemPower===true);setLoggedIn(true);},()=>setLoggedIn(false));},[]);
  useEffect(()=>{
    if(!loggedIn) return;
    void run(async()=>{await loadFloors();await refreshVoice();setCompanion(await api<CompanionSettings>('companion'));setMediaCaps(await api<MediaCapabilities>('media/get-media-capabilities',{}));setSpeakerVolume((await api<{percent:number}>('speaker-volume')).percent);await refreshMedia();});
    let closed=false;
    let retry:ReturnType<typeof setTimeout>;
    const open=()=>{
      if(closed) return;
      const socket=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/api/live');
      ws.current=socket;
      socket.onopen=()=>{
        setConnected(true);
        setPowerPending(false);
        setPowerPending(false);
        void api<State>('state').then(value=>setSystemPower(value.systemPower===true),()=>setSystemPower(false));
      };
      socket.onclose=()=>{setConnected(false);release();if(!closed) retry=setTimeout(open,1500);};
      socket.onmessage=event=>{
        const {type,data}=JSON.parse(event.data);
        if(type==='state') setState(data);
        if(type==='chat-delta') {
          const id=streamingReply.current??++replyId.current;
          streamingReply.current=id;
          setChat(old=>old.some(message=>message.id===id)?
            old.map(message=>message.id===id?{...message,text:message.text+data}:message):
            [...old,{id,role:'Explorer',text:data}]);
        }
        if(type==='chat-done'||type==='chat-error') streamingReply.current=null;
        if(type==='voice-state') setVoice(data);
        if(type==='mood') setHeardMood(data);
        if(type==='media-activity') setMediaActivity(data??'');
        if(type==='greeting') setChat(old=>[...old,{role:'Explorer',text:data}]);
        if(type==='voice-transcript') setChat(old=>[...old,{role:'Voice',text:data}]);
        if(type==='voice-test') {setNotice(data);void run(refreshVoice);}
        if(type==='drive-error'||type==='chat-error') setNotice(data,true);
      };
    };
    open();
    const hidden=()=>{if(document.hidden) release();};
    window.addEventListener('blur',release);
    document.addEventListener('visibilitychange',hidden);
    return ()=>{closed=true;clearTimeout(retry);release();ws.current?.close();window.removeEventListener('blur',release);document.removeEventListener('visibilitychange',hidden);};
  },[loggedIn]);
  useEffect(()=>{
    if(!floor) return;
    let current=true;
    setPoints([]);setMap(null);
    void run(async()=>{
      const list=await api<typeof revisions>('revisions?floor='+encodeURIComponent(floor));
      const selected=activeFloor?.active?await api<Revision>('revision/'+activeFloor.active):null;
      if(current){setRevisions(list);setMap(selected);}
    });
    return ()=>{current=false;};
  },[floor,activeFloor?.active]);
  useEffect(()=>{
    if(!loggedIn||!connected||state?.simulated!==false) {setScan(null);return;}
    let current=true;
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {const value=await api<ScanSample|null>('lidar');if(current) setScan(value);}
      catch {if(current) setScan(null);}
      if(current) timer=setTimeout(()=>void poll(),220);
    };
    void poll();
    return ()=>{current=false;clearTimeout(timer);};
  },[loggedIn,connected,state?.simulated]);
  useEffect(()=>{
    if(state?.mode!=='setup'||!connected) {setGrid(null);return;}
    let current=true;
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {const value=await api<Grid>('map/live');if(current) setGrid(value);}
      catch {if(current) setGrid(null);}
      if(current) timer=setTimeout(()=>void poll(),700);
    };
    void poll();
    return ()=>{current=false;clearTimeout(timer);};
  },[connected,state?.mode,state?.setupFloor]);
  useEffect(()=>{if(!connected||state?.mode==='autonomous') release();},[connected,state?.mode]);

  if(loggedIn===null) return <main><p role="status">Connecting to XPlorer…</p></main>;
  if(!loggedIn) return <main className="login"><img className="login-mascot" src={mascot} alt=""/><h1>XPlorer</h1><form onSubmit={event=>{event.preventDefault();void run(async()=>{
    await api('login',{token});setToken('');setLoggedIn(true);
  });}}><label>LAN access token<input type="password" autoComplete="current-password" value={token} onChange={event=>setToken(event.target.value)} required/></label><button>Connect</button></form>{notice.text&&<p role="alert">{notice.text}</p>}</main>;

  const mode=(mode:Mode)=>run(async()=>{release();setState(await api<State>('mode',{mode}));});
  const updateDraft=async(annotations:Annotation[])=>{
    if(!map) throw new Error('Select a map revision');
    const next=await api<Revision>('map/edit',{id:map.id,annotations});
    setMap(next);setRevisions(await api('revisions?floor='+encodeURIComponent(floor)));setPoints([]);
  };
  const add=()=>run(async()=>{
    if(!points.length) throw new Error('Mark the geometry on the map first');
    const last=points.at(-1)!;
    const base={name:label,kind};
    const shape=kind==='room'?{vertices:points.slice(0,-1),arrival:heading(last)}:
      kind==='keep-out'?{vertices:points}:kind==='poi'?{center:points[0],radius:Math.hypot(last.x-points[0].x,last.y-points[0].y)}:
      kind==='dock'?{approach:heading(last)}:{pose:heading(last)};
    await updateDraft([...(map?.annotations??[]),annotation.parse({...base,...shape})]);setLabel('');
  });
  return <>
    <header className="top-bar">
      <div className="identity">
        <details ref={menu} className="view-menu">
          <summary className="icon-button" aria-label="Menu" title="Menu"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></summary>
          <nav aria-label="Dashboard views">{(['Overview','Map',...(state?.simulated?['Drive']:[]),'Sounds','Sensors',...(state?.piTerminal?['Pi terminal']:[]),'Settings','Logs'] as View[]).map(destination=><button key={destination} aria-current={view===destination?'page':undefined} onClick={()=>navigate(destination)}>{destination}</button>)}</nav>
        </details>
        <button className="brand" onClick={()=>navigate('Overview')} aria-label="XPlorer overview"><img className="brand-icon" src={mascot} alt=""/><span>XPlorer</span></button>
      </div>
      <div className="header-controls">
        <div className="header-status">
          <span className="connection">{state?.simulated?'Simulator':'Hardware'} · {connected?'Connected':'Reconnecting'}</span>
          {connected&&voice?.enabled&&voice.available&&<span className="header-listening" role="status" title={voice.words.join(', ')}>{voice.ready&&voice.words.length&&voice.phase==='idle'?'Listening active':wakeStatus(voice)}</span>}
        </div>
        <label className="global-volume" title="Robot volume">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/></svg>
          <input aria-label="Robot volume" type="range" min="0" max="100" value={speakerDraft??speakerVolume??30}
            disabled={speakerVolume===null||(!mediaCaps?.speaker&&!state?.simulated)} onChange={event=>setSpeakerDraft(event.target.valueAsNumber)}/>
          <output>{speakerDraft??speakerVolume??'—'}%</output>
        </label>
        <BatteryIndicator telemetry={connected?state?.telemetry??null:null} estimated={state?.simulated===false}/>
        {view==='Overview'&&systemPower&&<>
          <button type="button" className="icon-button power-trigger" aria-label="Power options" title="Power options"
            popoverTarget="overview-power" disabled={!connected||powerPending}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M12 3v9m-4.9-6a8 8 0 1 0 9.8 0"/>
            </svg>
          </button>
          <div id="overview-power" className="power-popover" popover="auto" role="group" aria-label="Power options"
            onClick={event=>{if(event.target instanceof HTMLButtonElement) event.currentTarget.hidePopover();}}>
            <button type="button"
              disabled={!connected||powerPending} onClick={()=>void requestPower('reboot')}>Reboot</button>
            <button type="button"
              disabled={!connected||powerPending} onClick={()=>void requestPower('poweroff')}>Shutdown</button>
          </div>
        </>}
      </div>
    </header>
    <main className={view==='Overview'?'overview-main':undefined}>
      {notice.text&&<div role={notice.error?'alert':'status'} className={view==='Overview'?`toast${notice.error?' toast-error':''}`:'inline-notice'}>
        <span>{notice.text}</span><button aria-label="Dismiss message" onClick={()=>setNotice('')}>×</button>
      </div>}
      {view==='Overview'&&<div className="overview-shell">
        <nav className="mobile-overview" aria-label="Overview panels">
          <button aria-pressed={!mobileChat} onClick={()=>setMobileChat(false)}>Live</button>
          <button aria-pressed={mobileChat} onClick={()=>setMobileChat(true)}>Chat</button>
        </nav>
        <div className="overview-layout" data-mobile-chat={mobileChat}>
        <section className="overview-content" aria-label="Live overview">
          <div className="card-title overview-title"><h1>Overview</h1></div>
      <div className="overview">
        <div className="sensor-pane"><div className="card-title"><h2>Camera</h2><span>{connected&&cameraReady?'Live':camera?'Connecting':'Offline'}</span></div>
          <div className="sensor-frame">
            {camera?<img className="video camera-panel" src="/api/camera" alt="Live camera" onLoad={()=>setCameraReady(true)} onError={()=>{setCamera(false);setCameraReady(false);}}/>:
              <div className="sensor-placeholder"><p>Camera unavailable</p><button onClick={()=>setCamera(true)}>Reconnect camera</button></div>}
          </div>
        </div>
        <div className="sensor-pane"><div className="card-title"><h2>LiDAR</h2><button onClick={()=>navigate('Map')}>Open map</button></div><LidarView scan={scan}/></div>
      </div>
        {!state?.simulated&&state?.job&&<p className="overview-job" role="status">{state.job.action} · {state.job.status} {state.job.detail}</p>}
        </section>
        <section className="chat-panel" aria-label="Chat with XPlorer"><div className="card-title chat-title"><h2>Chat</h2>
        </div><div className="messages" role="log" ref={messageList}>{chat.map((m,i)=><p key={i}><strong>{m.role}</strong> {m.text}</p>)}</div>
          <form onSubmit={event=>{event.preventDefault();const text=prompt.trim();if(!text)return;setChat(old=>[...old,{role:'You',text}]);setPrompt('');void run(()=>api('chat',{prompt:text}));}}>
            <input aria-label="Message" value={prompt} onChange={event=>setPrompt(event.target.value)} maxLength={4000} placeholder="Ask Explorer…"/><button>Send</button>
          </form>
        </section>
      </div></div>}
      {view==='Map'&&<section id="map"><div className="card-title"><h2>Map</h2><span>{state?.mode==='setup'?'Capturing':map?.id&&map.id===activeFloor?.active?'Active revision':'Map setup'}</span></div>
        <div className="wizard" aria-label="Map setup guide">
          <h3>{state?.mode==='setup'?'Capture the room':map?'Review the map':'Set up a map'}</h3>
          <p>{state?.mode==='setup'
            ?'Keep XPlorer level and still. Wait for the map preview, then save a draft. Leave areas blocked from the sensor marked as unknown.'
            :map?'Mark the room boundary and an arrival point. Add keep-out polygons where needed, then activate the finished revision. XPlorer looks for a room match when it is set down.'
            :'Add or select a floor. Place XPlorer on a level spot with a clear view of the room, then start capture.'}</p>
          {!state?.simulated&&!scan&&<p role="status">Waiting for a live LiDAR scan.</p>}
        </div>
        <form onSubmit={event=>{event.preventDefault();void run(async()=>{await api('floors',{floor:newFloor});setFloor(newFloor.trim());setNewFloor('');await loadFloors();});}}>
          <input aria-label="New floor name" value={newFloor} onChange={event=>setNewFloor(event.target.value)} placeholder="New floor" required/><button>Add floor</button>
        </form>
        <div className="actions">
          <select aria-label="Floor" disabled={state?.mode==='setup'} value={floor} onChange={event=>setFloor(event.target.value)}>{floors.map(row=><option key={row.name}>{row.name}</option>)}</select>
          <button disabled={!floor||!connected||(!state?.simulated&&!scan)||state?.mode==='setup'} onClick={()=>void run(async()=>{setMap(null);setState(await api<State>('map/start',{floor}));})}>Start capture</button>
          <button disabled={state?.mode!=='setup'||!grid} onClick={()=>void run(async()=>{const result=await api<Revision>('map/save',{});setFloor(result.floor);setMap(result);setRevisions(await api('revisions?floor='+encodeURIComponent(result.floor)));})}>Save draft</button>
          <button disabled={state?.mode!=='setup'} onClick={()=>void mode('remote')}>Discard capture</button>
          <button disabled={!floor||state?.mode==='setup'} onClick={()=>void run(()=>api('command/relocalize',{floor,...(points[0]?{hint:pose.parse(heading(points[0]))}:{})}))}>Relocalize</button>
          <select aria-label="Map revision" value={map?.id??''} onChange={event=>{const id=event.target.value;void run(async()=>{setMap(id?await api('revision/'+id):null);setPoints([]);});}}>
            <option value="">Select revision</option>{revisions.map(row=><option key={row.id} value={row.id}>{row.id===activeFloor?.active?'Active · ':''}{new Date(row.created).toLocaleTimeString()} · {row.id.slice(0,6)}</option>)}
          </select>
          <button disabled={!map||map.id===activeFloor?.active||state?.mode==='setup'} onClick={()=>void run(async()=>{if(map){setState(await api<State>('map/activate',{floor:map.floor,id:map.id}));await loadFloors();}})}>Activate revision</button>
        </div>
        <MapView theme={theme} map={state?.mode==='setup'?null:map} grid={grid} robot={map?.id===state?.revision?state?.pose??null:null} points={points} click={p=>setPoints(old=>[...old.slice(-99),p])}/>
        {map&&state?.mode!=='setup'&&<><div className="actions"><select aria-label="Annotation type" value={kind} onChange={event=>{setKind(event.target.value as Annotation['kind']);setPoints([]);}}>
          <option value="room">Room</option><option value="poi">Point of interest</option><option value="keep-out">Keep-out</option><option value="pose">Named pose</option><option value="dock">Dock</option>
          </select><input aria-label="Annotation name" placeholder="Name" value={label} onChange={event=>setLabel(event.target.value)}/>
          <button onClick={()=>void add()}>Save annotation as draft</button><button onClick={()=>setPoints([])}>Clear marks</button></div>
          <p>{kind==='room'?'Mark polygon vertices, then the arrival point.':kind==='poi'?'Mark the center and a point on the edge.':kind==='keep-out'?'Mark the vertices of the keep-out polygon.':'Mark the target position.'}</p>
          <ul>{map.annotations.map((entry,i)=><li key={i}>{entry.name} · {entry.kind} <button onClick={()=>void run(()=>updateDraft(map.annotations.filter((_,index)=>index!==i)))}>Remove</button></li>)}</ul>
        </>}
        {state?.proposals.map(proposal=><p key={proposal.id}>{proposal.zone.name} · {proposal.zone.kind}{' '}
          <button onClick={()=>void run(async()=>{const draft=await api<Revision>('map/proposal',{id:proposal.id,approve:true});setFloor(draft.floor);setMap(draft);setRevisions(await api('revisions?floor='+encodeURIComponent(draft.floor)));})}>Accept as draft</button>{' '}
          <button onClick={()=>void run(()=>api('map/proposal',{id:proposal.id,approve:false}))}>Dismiss</button></p>)}
      </section>}
      {view==='Drive'&&state?.simulated&&<section><h2>Drive</h2><nav aria-label="Driving mode">
          <button aria-pressed={state?.mode==='remote'} onClick={()=>void mode('remote')}>Remote</button>
          <button aria-pressed={state?.mode==='autonomous'} disabled={!state?.provider||!state.simulated} onClick={()=>void mode('autonomous')}>Autonomous</button>
          <button onClick={()=>navigate('Map')}>Map setup</button>
        </nav>
        <div className="directions">{([['Forward',.12,0],['Left',0,.55],['Reverse',-.1,0],['Right',0,-.55]] as const).map(([text,linear,angular])=><button key={text}
          disabled={!connected||!state?.simulated||state.mode==='autonomous'}
          onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);hold(linear,angular);}}
          onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
          onKeyDown={event=>{if((event.key===' '||event.key==='Enter')&&!event.repeat){event.preventDefault();hold(linear,angular);}}}
          onKeyUp={release} onBlur={release}>{text}</button>)}</div>
        {state?.job&&<p role="status">{state.job.action} · {state.job.status} {state.job.detail} {state.job.displacement?.toFixed(2)} {state.job.displacement!==undefined?'m':''}</p>}
        {state?.batteryHelp&&<p role="status">Low battery. Place Explorer on the charging dock.</p>}
        </section>}
      {state?.piTerminal&&<div hidden={view!=='Pi terminal'}><PiTerminal/></div>}
      {view==='Sensors'&&<>
        <section className="workspace"><h2>Power and position</h2><dl>
          <dt>Battery estimate</dt><dd>{state?.telemetry.battery??'—'}%</dd>
          <dt>Voltage</dt><dd>{state?.telemetry.voltage??'—'} V</dd>
          <dt>Current</dt><dd>{state?.telemetry.current??'—'} A</dd>
          <dt>Floor</dt><dd>{state?.floor??'Unknown'}</dd>
          <dt>Pose</dt><dd>{state?.pose?[state.pose.x,state.pose.y,state.pose.heading].map(n=>n.toFixed(2)).join(' / '):'Unresolved'}</dd>
        </dl></section>
        <ImuChart sample={connected?state?.imu??null:null}/>
      </>}
      {view==='Settings'&&<>
      <section className="workspace"><h2>Appearance</h2>
        <label>Theme <select value={theme??'system'} onChange={event=>setTheme(event.target.value)}>
          <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
        </select></label>
      </section>
      {!state?.simulated&&<section><h2>Battery</h2>
        <form onSubmit={event=>{event.preventDefault();void run(async()=>{
          await api('battery-capacity',{capacityAh:capacityDraft?.trim()?Number(capacityDraft):null});
          setCapacityDraft(null);
          setNotice('Battery capacity saved');
        });}}>
          <label>Pack capacity (Ah) <input type="number" min=".1" max="100" step="any" placeholder="Unknown"
            value={capacityDraft??state?.telemetry.capacityAh??''} onChange={event=>setCapacityDraft(event.target.value)}/></label>
          <button disabled={capacityDraft===null}>Save capacity</button>
        </form>
        <p className="muted">Use the capacity of the full pack. Runtime is estimated from smoothed charge and recent discharge current.</p>
      </section>}
      <section><h2>Companion</h2>
        <form onSubmit={event=>{event.preventDefault();void run(async()=>{setCompanion(await api<CompanionSettings>('companion',companion));setNotice('Companion settings saved');});}}>
          <label>Response style <input value={companion.personality} maxLength={500} onChange={event=>setCompanion({...companion,personality:event.target.value})}/></label>
          <label><input type="checkbox" checked={companion.greeting} onChange={event=>setCompanion({...companion,greeting:event.target.checked})}/> Idle greeting in simulator</label>
          <label>Low battery (%) <input type="number" min={5} max={40} value={companion.lowBattery} onChange={event=>setCompanion({...companion,lowBattery:Number(event.target.value)})}/></label>
          <button>Save settings</button>
        </form>
      </section>
      <section className="workspace"><h2>Voice</h2>
        <label className="setting-row"><span>Local speech model</span>
          <select value={voice?.language??'en'} disabled={!voice?.available||voicePending||!!mediaActivity}
            onChange={event=>{
              const language=event.target.value;
              setVoicePending(true);
              void run(async()=>{
                try {
                  setVoice(await api<VoiceSettings>('voice/language',{language}));
                  setWake('');
                  setWakeFeedback(null);
                } finally {setVoicePending(false);}
              });
            }}>
            <option value="en" disabled={!voice?.languages.includes('en')}>English</option>
            <option value="de" disabled={!voice?.languages.includes('de')}>{voice?.languages.includes('de')?'Deutsch':'Deutsch (not installed)'}</option>
          </select>
        </label>
        <label className="setting-row"><span>Speech after wake word</span>
          <select value={voice?.transcriptionMode??'local'} aria-describedby="transcription-help"
            disabled={!voice?.available||voicePending} onChange={event=>{
              const mode=event.target.value;
              setVoicePending(true);
              void run(async()=>{
                try {setVoice(await api<VoiceSettings>('voice/transcription',{mode}));}
                finally {setVoicePending(false);}
              });
            }}>
            <option value="local">Local · Vosk</option>
            <option value="openai" disabled={!voice?.cloudAvailable}>OpenAI · with local fallback</option>
          </select>
        </label>
        <p id="transcription-help" className="muted">
          {voice?.cloudAvailable
            ?'OpenAI receives the recorded command after the wake word. Wake-word detection stays local.'
            :'OpenAI requires an API key on the robot. Local transcription is available offline.'}
          {voice?.lastEvent?.source==='fallback'&&' The last command used local fallback.'}
        </p>
        <label className="setting-row"><span>Listen for wake words</span>
          <input type="checkbox" checked={voice?.enabled??false} disabled={!voice||!voice.available||voicePending} onChange={event=>{
            const enabled=event.target.checked;
            setVoicePending(true);
            void run(async()=>{try {setVoice(await api<VoiceSettings>('voice/listening',{enabled}));} finally {setVoicePending(false);}});
          }}/></label>
        <p className="muted" role="status">{!voice?.available?'Voice engine unavailable':!voice.enabled?'Microphone listening is off':wakeStatus(voice)}</p>
        <ul className="wake-words" aria-label="Wake words">
          {voice?.words.map(word=><li key={word.toLowerCase()}><span>{word}</span>
            <button type="button" aria-label={'Remove '+word} disabled={voicePending} onClick={()=>void updateWakeWord('remove',word)}>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="m3.5 3.5 5 5m0-5-5 5"/></svg>
            </button>
          </li>)}
        </ul>
        <form className="wake-word-form" onSubmit={event=>{event.preventDefault();if(wake.trim()) void updateWakeWord('add',wake);}}>
          <input aria-label="New wake word" placeholder="Add a wake word or phrase" maxLength={80}
            value={wake} aria-describedby={wakeFeedback?'wake-word-feedback':undefined} aria-invalid={wakeFeedback?.error||undefined}
            onChange={event=>{setWake(event.target.value);setWakeFeedback(null);}} />
          <button disabled={!voice||voicePending||!wake.trim()}><span aria-hidden="true">+ </span>Add</button>
        </form>
        <WakeWordDialog key={voice?.language} disabled={!voice?.available||state?.simulated===true||voicePending||!!mediaActivity}
          save={async word=>{
            setVoice(await api<VoiceSettings>('voice/words',{action:'add',word,language:voice?.language}));
            setWakeFeedback({text:`Saved “${word}”.`});
          }}/>
        {wakeFeedback&&<p id="wake-word-feedback" role={wakeFeedback.error?'alert':'status'}
          className={wakeFeedback.error?'wake-error':'muted'}>{wakeFeedback.text}</p>}
        <p className="muted">Recognized speech, Pi replies and actions are recorded in <button className="text-button" onClick={()=>navigate('Logs')}>Logs</button>.</p>
      </section>
      {systemPower&&<section><h2>Power</h2><div className="actions">
        <button disabled={!connected||powerPending} onClick={()=>void requestPower('reboot')}>Restart</button>
        <button disabled={!connected||powerPending} onClick={()=>void requestPower('poweroff')}>Shut down</button>
      </div></section>}
      </>}
      {view==='Sounds'&&<section className="workspace">
        <div className="card-title"><h2>Sounds</h2>{mediaActivity&&<span role="status">{mediaActivity}</span>}</div>
        <ul className="sound-list">{soundCues.map(sound=><li key={sound}>
          <span>{sound==='wake-acknowledged'?'Wake-word acknowledgement':sound}</span>
          <button aria-label={'Preview '+sound} onClick={()=>void run(async()=>{
            preview.current?.pause();
            const audio=new Audio('/api/media/sound/'+sound);
            preview.current=audio;
            await audio.play();
          })}>Preview</button>
          <button aria-label={'Play '+sound+' on XPlorer'} disabled={(!mediaCaps?.speaker&&!state?.simulated)||!!mediaActivity}
            onClick={()=>void run(()=>api('media/play-sound',{sound}))}>Play on XPlorer</button>
        </li>)}</ul>
        {heardMood&&<p className="muted">Last played · {heardMood==='wake-acknowledged'?'Wake-word acknowledgement':heardMood}</p>}
        <h2>Media</h2>
        <div className="actions">
          <button disabled={!mediaCaps?.camera} onClick={()=>void run(async()=>{await api('media/take-photo',{});await refreshMedia();})}>Take photo</button>
          <label>Recording length (s) <input type="number" min={1} max={10} value={recordSeconds} onChange={event=>setRecordSeconds(Number(event.target.value))}/></label>
          <button disabled={!mediaCaps?.microphone||!!mediaActivity} onClick={()=>void run(async()=>{await api('media/record-audio',{seconds:recordSeconds});await refreshMedia();})}>Record microphone</button>
          <button onClick={()=>void run(refreshMedia)}>Refresh media</button>
          {mediaActivity&&<span role="status">{mediaActivity}</span>}
        </div>
        {transcript&&<p role="status">{transcript}</p>}
        {media.length>0&&<ul className="media-items">{[...media].reverse().map(item=><li key={item.id}>
          {item.kind==='photo'?<a href={'/api/media/file/'+item.id} target="_blank" rel="noreferrer"><img loading="lazy" src={'/api/media/file/'+item.id} alt="Robot camera photo"/></a>:
            <div><audio controls preload="none" src={'/api/media/file/'+item.id}/>
            <div className="actions">
              <button disabled={!mediaCaps?.speaker||!!mediaActivity} onClick={()=>void run(()=>api('media/play-audio',{id:item.id}))}>Play on Explorer</button>
              <button disabled={!mediaCaps?.localTranscription||!!mediaActivity} onClick={()=>void run(async()=>{
                const result=await api<{text:string}>('media/transcribe-audio',{id:item.id});
                setTranscript(result.text||'No words recognized.');
              })}>Transcribe locally</button>
            </div></div>}
          <button onClick={()=>void run(async()=>{await api('media/delete-media',{id:item.id});await refreshMedia();})}>Delete {item.kind}</button>
        </li>)}</ul>}
      </section>}
      {view==='Logs'&&<VoiceHistory voice={voice} turns={logs.turns} next={logs.next} error={logError}
        refresh={()=>void loadLogs()} older={()=>{if(logs.next) void loadLogs(logs.next);}}/>}
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App/>);
