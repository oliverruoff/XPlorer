import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {Annotation,CompanionSettings,Grid,Mode,Pose,Revision} from '../server/schema.ts';
import type {Robot} from '../server/robot.ts';
import {moods,soundCues,type SoundCue} from '../server/media-schema.ts';
import {pose,annotation,defaultCompanion} from '../server/schema.ts';
import './style.css';
import {PiTerminal} from './pi-terminal.tsx';
import {ImuChart} from './imu-chart.tsx';
import {RobotModel} from './robot-model.tsx';
import type {ImuSample} from '../server/hardware.ts';

type State=ReturnType<Robot['state']>&{piTerminal?:boolean;imu?:ImuSample|null;imuRest?:[number,number,number]|null;systemPower?:boolean};

function BatteryIndicator({value,estimated}:{value:number|null;estimated:boolean}) {
  const label=value===null?'Battery: no live data':`Battery: ${estimated?'approximately ':''}${value}%`;
  return <div className="header-battery" data-low={value!==null&&value<=20} role="img" aria-label={label} title={label}>
    <span className="battery-fill" aria-hidden="true" style={{width:`${value??0}%`}}/>
    <span className="battery-value" aria-hidden="true">{value===null?'—':`${estimated?'≈':''}${value}%`}</span>
  </div>;
}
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

function MapView({map,grid,robot,points,click}:{map:Revision|null;grid:Grid|null;robot:Pose|null;points:Point[];click:(p:Point)=>void}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const surface=map?.grid??grid;
  useEffect(()=>{
    const ctx=canvas.current?.getContext('2d');
    if(!ctx||!surface) return;
    const {width,height,resolution,origin,cells}=surface;
    const scale=8;
    const x=(value:number)=>(value-origin.x)/resolution*scale;
    const y=(value:number)=>(height-(value-origin.y)/resolution)*scale;
    for(let i=0;i<cells.length;i++) {
      ctx.fillStyle=cells[i]===0?'#dceae5':cells[i]<0?'#697678':'#172a30';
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
      ctx.strokeStyle=entry.kind==='keep-out'?'#b83732':'#1c7661';
      ctx.fillStyle=entry.kind==='keep-out'?'#e9847460':'#3aa88b45';
      const p=entry.kind==='room'?entry.arrival:entry.kind==='poi'?entry.center:entry.kind==='pose'?entry.pose:entry.kind==='dock'?entry.approach:null;
      if(entry.kind==='room'||entry.kind==='keep-out') poly(entry.vertices,true);
      if(entry.kind==='poi') {
        ctx.beginPath();ctx.arc(x(entry.center.x),y(entry.center.y),entry.radius/resolution*scale,0,Math.PI*2);ctx.fill();ctx.stroke();
      }
      if(p) {
        ctx.fillStyle='#153a33';
        ctx.fillRect(x(p.x)-2,y(p.y)-2,4,4);
        ctx.font='12px system-ui';
        ctx.fillText(entry.name,x(p.x)+6,y(p.y)-5);
      }
    }
    ctx.strokeStyle='#ad4705';ctx.fillStyle='#ad4705';
    poly(points,false);
    for(const p of points) ctx.fillRect(x(p.x)-3,y(p.y)-3,6,6);
    if(robot) {
      ctx.strokeStyle='#194fed';ctx.fillStyle='#194fed';
      ctx.beginPath();ctx.arc(x(robot.x),y(robot.y),5,0,Math.PI*2);ctx.fill();
      poly([robot,{x:robot.x+.23*Math.cos(robot.heading),y:robot.y+.23*Math.sin(robot.heading)}],false);
    }
  },[surface,map,robot,points]);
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
  const [notice,setNotice]=useState('');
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
  const [chat,setChat]=useState<{role:string;text:string}[]>([]);
  const [voice,setVoice]=useState<{word:string;candidate:string|null;tested:boolean}|null>(null);
  const [mood,setMood]=useState<SoundCue>('happy');
  const [heardMood,setHeardMood]=useState<SoundCue|null>(null);
  const [media,setMedia]=useState<MediaItem[]>([]);
  const [mediaCaps,setMediaCaps]=useState<MediaCapabilities|null>(null);
  const [mediaActivity,setMediaActivity]=useState('');
  const [recordSeconds,setRecordSeconds]=useState(3);
  const [transcript,setTranscript]=useState('');
  const preview=useRef<HTMLAudioElement|null>(null);
  const [wake,setWake]=useState('Explorer');
  const [companion,setCompanion]=useState<CompanionSettings>(defaultCompanion);
  const [camera,setCamera]=useState(true);
  const [speakerVolume,setSpeakerVolume]=useState<number|null>(null);
  const [speakerDraft,setSpeakerDraft]=useState<number|null>(null);
  const ws=useRef<WebSocket|null>(null);
  const repeat=useRef<ReturnType<typeof setInterval>|null>(null);
  const activeFloor=floors.find(row=>row.name===floor);
  const refreshMedia=async()=>setMedia(await api<MediaItem[]>('media/list-media',{}));
  const refreshVoice=async()=>setVoice(await api<NonNullable<typeof voice>>('voice'));
  const loadFloors=async()=>{const result=await api<Floor[]>('floors');setFloors(result);setFloor(old=>old||result[0]?.name||'');};
  const run=async(action:()=>Promise<unknown>)=>{try {setNotice('');await action();}catch(error){setNotice(String((error as Error).message));}};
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
      if(active) {setSpeakerDraft(null);setNotice(error.message);}
    }),250);
    return ()=>{active=false;clearTimeout(timer);};
  },[speakerDraft]);
  const send=(linear:number,angular:number)=>{
    if(ws.current?.readyState===WebSocket.OPEN) ws.current.send(JSON.stringify({linear,angular}));
  };
  const release=()=>{if(repeat.current) clearInterval(repeat.current);repeat.current=null;send(0,0);};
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
        void api<State>('state').then(value=>setSystemPower(value.systemPower===true),()=>setSystemPower(false));
      };
      socket.onclose=()=>{setConnected(false);release();if(!closed) retry=setTimeout(open,1500);};
      socket.onmessage=event=>{
        const {type,data}=JSON.parse(event.data);
        if(type==='state') setState(data);
        if(type==='chat-delta') setChat(old=>{
          const latest=old.at(-1);
          return latest?.role==='Explorer'?[...old.slice(0,-1),{role:'Explorer',text:latest.text+data}]:[...old,{role:'Explorer',text:data}];
        });
        if(type==='mood') setHeardMood(data);
        if(type==='media-activity') setMediaActivity(data??'');
        if(type==='greeting') setChat(old=>[...old,{role:'Explorer',text:data}]);
        if(type==='voice-transcript') setChat(old=>[...old,{role:'Voice',text:data}]);
        if(type==='voice-test') {setNotice(data);void run(refreshVoice);}
        if(type==='drive-error'||type==='chat-error') setNotice(data);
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
    if(state?.mode==='setup') void run(async()=>setGrid(await api<Grid>('map/live')));
    else setGrid(null);
  },[state?.mode]);
  useEffect(()=>{if(!connected||state?.mode==='autonomous') release();},[connected,state?.mode]);

  if(loggedIn===null) return <main><p role="status">Connecting to XPlorer…</p></main>;
  if(!loggedIn) return <main className="login"><h1>XPlorer</h1><form onSubmit={event=>{event.preventDefault();void run(async()=>{
    await api('login',{token});setToken('');setLoggedIn(true);
  });}}><label>LAN access token<input type="password" autoComplete="current-password" value={token} onChange={event=>setToken(event.target.value)} required/></label><button>Connect</button></form>{notice&&<p role="alert">{notice}</p>}</main>;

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
    <header><div><h1>XPlorer</h1><span>{state?.simulated?'Simulator':'Hardware'} · {connected?'Connected':'Reconnecting'}</span></div>
      <div className="header-controls">
        <BatteryIndicator value={connected?state?.telemetry.battery??null:null} estimated={state?.simulated===false}/>
        {systemPower&&<div className="header-power">
          <button disabled={!connected||powerPending} onClick={()=>void requestPower('reboot')}>Restart</button>
          <button disabled={!connected||powerPending} onClick={()=>void requestPower('poweroff')}>Shut down</button>
        </div>}
        <button className="stop" onClick={()=>{release();preview.current?.pause();void run(()=>api('stop',{}));}}>Stop</button>
      </div>
    </header>
    <main>
      {notice&&<div role="alert" className="notice">{notice}<button onClick={()=>setNotice('')}>Dismiss</button></div>}
      <div className="dashboard">
        <section><h2>Drive</h2><nav aria-label="Driving mode">
          <button aria-pressed={state?.mode==='remote'} onClick={()=>void mode('remote')}>Remote</button>
          <button aria-pressed={state?.mode==='autonomous'} disabled={!state?.provider||!state.simulated} onClick={()=>void mode('autonomous')}>Autonomous</button>
          <a href="#map">Map setup</a>
        </nav>
        <div className="directions">{([['Forward',.12,0],['Left',0,.55],['Reverse',-.1,0],['Right',0,-.55]] as const).map(([text,linear,angular])=><button key={text}
          disabled={!connected||!state?.simulated||state.mode==='autonomous'}
          onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);hold(linear,angular);}}
          onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
          onKeyDown={event=>{if((event.key===' '||event.key==='Enter')&&!event.repeat){event.preventDefault();hold(linear,angular);}}}
          onKeyUp={release} onBlur={release}>{text}</button>)}</div>
        {state?.job&&<p role="status">{state.job.action} · {state.job.status} {state.job.detail} {state.job.displacement?.toFixed(2)} {state.job.displacement!==undefined?'m':''}</p>}
        {state?.batteryHelp&&<p role="status">Low battery. Place Explorer on the charging dock.</p>}
        <dl><dt>{state?.simulated===false?'Battery (estimated)':'Battery'}</dt><dd>{state?.telemetry.battery==null?'—':state.telemetry.battery+' %'}</dd><dt>Voltage</dt><dd>{state?.telemetry.voltage??'—'} V</dd>
          <dt>Current</dt><dd>{state?.telemetry.current??'—'} A</dd><dt>Charging</dt><dd>{state?.telemetry.charging==null?'Unknown':state.telemetry.charging?'Yes':'No'}</dd>
          <dt>Telemetry</dt><dd>{state?.telemetry.observedAt?new Date(state.telemetry.observedAt).toLocaleTimeString():'Unavailable'}</dd>
          <dt>Active floor</dt><dd>{state?.floor??'—'}</dd><dt>Pose</dt><dd>{state?.pose?[state.pose.x,state.pose.y,state.pose.heading].map(n=>n.toFixed(2)).join(' / '):'Unresolved'}</dd></dl>
        </section>
        <section><h2>XPlorer</h2><RobotModel sample={connected?state?.imu??null:null} rest={state?.imuRest??null}/>
          <label className="speaker-volume">Robot volume <output>{speakerDraft??speakerVolume??'—'}%</output>
            <input aria-label="Robot volume" type="range" min="0" max="100" value={speakerDraft??speakerVolume??30}
              disabled={speakerVolume===null||!mediaCaps?.speaker} onChange={event=>setSpeakerDraft(event.target.valueAsNumber)}/>
          </label>
          <div className="actions emotion-buttons" aria-label="Robot emotions">
            {moods.map(cue=><button key={cue} disabled={!mediaCaps?.speaker||!!mediaActivity}
              onClick={()=>void run(()=>api('media/express-mood',{mood:cue}))}>{cue}</button>)}
          </div>
        </section>
        {state?.piTerminal?<PiTerminal/>:<section><h2>Chat</h2><div className="messages" role="log">{chat.map((m,i)=><p key={i}><strong>{m.role}</strong> {m.text}</p>)}</div>
          <form onSubmit={event=>{event.preventDefault();const text=prompt.trim();if(!text)return;setChat(old=>[...old,{role:'You',text}]);setPrompt('');void run(()=>api('chat',{prompt:text}));}}>
            <input aria-label="Message" value={prompt} onChange={event=>setPrompt(event.target.value)} maxLength={4000} placeholder="Ask Explorer…"/><button>Send</button>
          </form>
        </section>}
      </div>
      <section><h2>Camera</h2>{camera?<img className="video camera-panel" src="/api/camera" alt="Live camera" onError={()=>setCamera(false)}/>:<p className="empty">Camera unavailable</p>}
        {!camera&&<button onClick={()=>setCamera(true)}>Reconnect camera</button>}</section>
      {state?.simulated===false&&<ImuChart sample={connected?state.imu??null:null}/>}
      <section id="map"><h2>Map setup</h2>
        <form onSubmit={event=>{event.preventDefault();void run(async()=>{await api('floors',{floor:newFloor});setFloor(newFloor.trim());setNewFloor('');await loadFloors();});}}>
          <input aria-label="New floor name" value={newFloor} onChange={event=>setNewFloor(event.target.value)} placeholder="New floor" required/><button>Add floor</button>
        </form>
        <div className="actions">
          <select aria-label="Floor" disabled={state?.mode==='setup'} value={floor} onChange={event=>setFloor(event.target.value)}>{floors.map(row=><option key={row.name}>{row.name}</option>)}</select>
          <button disabled={!floor||!state?.simulated||state.mode==='setup'} onClick={()=>void run(async()=>{setMap(null);setState(await api<State>('map/start',{floor}));})}>Start capture</button>
          <button disabled={state?.mode!=='setup'} onClick={()=>void run(async()=>{const result=await api<Revision>('map/save',{});setFloor(result.floor);setMap(result);setRevisions(await api('revisions?floor='+encodeURIComponent(result.floor)));})}>Save draft</button>
          <button disabled={state?.mode!=='setup'} onClick={()=>void mode('remote')}>Discard capture</button>
          <button disabled={!floor||state?.mode==='setup'} onClick={()=>void run(()=>api('command/relocalize',{floor,...(points[0]?{hint:pose.parse(heading(points[0]))}:{})}))}>Relocalize</button>
          <select aria-label="Map revision" value={map?.id??''} onChange={event=>{const id=event.target.value;void run(async()=>{setMap(id?await api('revision/'+id):null);setPoints([]);});}}>
            <option value="">Select revision</option>{revisions.map(row=><option key={row.id} value={row.id}>{row.id===activeFloor?.active?'Active · ':''}{new Date(row.created).toLocaleTimeString()} · {row.id.slice(0,6)}</option>)}
          </select>
          <button disabled={!map||map.id===activeFloor?.active||state?.mode==='setup'} onClick={()=>void run(async()=>{if(map){setState(await api<State>('map/activate',{floor:map.floor,id:map.id}));await loadFloors();}})}>Activate revision</button>
        </div>
        <MapView map={map} grid={grid} robot={map?.id===state?.revision?state?.pose??null:null} points={points} click={p=>setPoints(old=>[...old.slice(-99),p])}/>
        {map&&<><div className="actions"><select aria-label="Annotation type" value={kind} onChange={event=>{setKind(event.target.value as Annotation['kind']);setPoints([]);}}>
          <option value="room">Room</option><option value="poi">Point of interest</option><option value="keep-out">Keep-out</option><option value="pose">Named pose</option><option value="dock">Dock</option>
          </select><input aria-label="Annotation name" placeholder="Name" value={label} onChange={event=>setLabel(event.target.value)}/>
          <button onClick={()=>void add()}>Save annotation as draft</button><button onClick={()=>setPoints([])}>Clear marks</button></div>
          <p>{kind==='room'?'Mark polygon vertices, then the arrival point.':kind==='poi'?'Mark the center and a point on the edge.':kind==='keep-out'?'Mark the vertices of the keep-out polygon.':'Mark the target position.'}</p>
          <ul>{map.annotations.map((entry,i)=><li key={i}>{entry.name} · {entry.kind} <button onClick={()=>void run(()=>updateDraft(map.annotations.filter((_,index)=>index!==i)))}>Remove</button></li>)}</ul>
        </>}
        {state?.proposals.map(proposal=><p key={proposal.id}>{proposal.zone.name} · {proposal.zone.kind}{' '}
          <button onClick={()=>void run(async()=>{const draft=await api<Revision>('map/proposal',{id:proposal.id,approve:true});setFloor(draft.floor);setMap(draft);setRevisions(await api('revisions?floor='+encodeURIComponent(draft.floor)));})}>Accept as draft</button>{' '}
          <button onClick={()=>void run(()=>api('map/proposal',{id:proposal.id,approve:false}))}>Dismiss</button></p>)}
      </section>
      <section><h2>Companion</h2>
        <form onSubmit={event=>{event.preventDefault();void run(async()=>{setCompanion(await api<CompanionSettings>('companion',companion));setNotice('Companion settings saved');});}}>
          <label>Response style <input value={companion.personality} maxLength={500} onChange={event=>setCompanion({...companion,personality:event.target.value})}/></label>
          <label><input type="checkbox" checked={companion.greeting} onChange={event=>setCompanion({...companion,greeting:event.target.checked})}/> Idle greeting in simulator</label>
          <label>Low battery (%) <input type="number" min={5} max={40} value={companion.lowBattery} onChange={event=>setCompanion({...companion,lowBattery:Number(event.target.value)})}/></label>
          <button>Save settings</button>
        </form>
      </section>
      <section><h2>Robot sounds and media</h2>
        <div className="actions">
          <label>Mood <select aria-label="Mood" value={mood} onChange={event=>setMood(event.target.value as SoundCue)}>
            {soundCues.map(value=><option key={value} value={value}>{value==='wake-acknowledged'?'Wake-word acknowledgement':value}</option>)}
          </select></label>
          <button onClick={()=>void run(async()=>{
            preview.current?.pause();
            const audio=new Audio('/api/media/sound/'+mood);
            preview.current=audio;
            await audio.play();
          })}>Preview in browser</button>
          <button disabled={!mediaCaps?.speaker||!!mediaActivity||mood==='wake-acknowledged'} onClick={()=>void run(()=>api('media/express-mood',{mood}))}>Play on Explorer</button>
          {heardMood&&<span role="status">{heardMood==='wake-acknowledged'?'Wake word detected':'Last expression '+heardMood}</span>}
        </div>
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
      </section>
      <section><h2>Voice</h2><p>Wake word <strong>{voice?.word??'Explorer'}</strong></p>
        <form onSubmit={event=>{event.preventDefault();void run(async()=>{const result=await api<{detail?:string}>('command/set-wake-word',{word:wake});if(result.detail)throw new Error(result.detail);await refreshVoice();});}}>
          <input aria-label="Candidate wake word" value={wake} onChange={event=>setWake(event.target.value)}/><button>Stage word</button>
        </form>
        {voice?.candidate&&<div className="actions"><button onClick={()=>void run(async()=>{const result=await api<{status:string}>('voice/test',{});setNotice(result.status);await refreshVoice();})}>Test {voice.candidate}</button>
          <button disabled={!voice.tested} onClick={()=>void run(async()=>{await api('voice/confirm',{});await refreshVoice();})}>Confirm</button></div>}
      </section>
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App/>);
