/// <reference types="vite/client" />
import React,{useCallback,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import type {CompanionSettings,Mode} from '../server/schema.ts';
import type {Robot} from '../server/robot.ts';
import type {EnergyMode,EnergySelection,IdleSettings} from '../server/standby.ts';
import {soundCues,type SoundCue} from '../server/media-schema.ts';
import {CronSettings} from './cron-settings.tsx';
import {SkillSettings} from './skill-settings.tsx';
import {defaultCompanion} from '../server/schema.ts';
import {RobotName} from './robot-name.ts';
import '@fontsource-variable/roboto/wght.css';
import './style.css';
import './drive-keys.css';
import mascot from './assets/xplorer-mascot.png';
import {LidarView} from './live-sensors.tsx';
import {PiTerminal} from './pi-terminal.tsx';
import {ImuChart,TemperatureChart} from './imu-chart.tsx';
import {VoltageChart} from './voltage-chart.tsx';
import {BatteryIndicator} from './battery-indicator.tsx';
import {WheelTelemetry} from './wheel-telemetry.tsx';
import {WheelPath} from './wheel-path.tsx';
import {dashboardView,dashboardViews,type View} from '../dashboard-views.ts';
import {defaultDriveSpeed,type DriveSpeed} from '../drive-speed.ts';
import type {VoiceTool} from '../server/voice-log.ts';
import {DriveKeypad} from './drive-keypad.tsx';
import {VoiceHistory,wakeStatus,type VoiceStatus} from './voice-history.tsx';
import {MapWorkspace} from './map-workspace.tsx';
import {Easy,EasyReply} from './easy.tsx';
import {OverviewMap} from './overview-map.tsx';
const RobotPreview=React.lazy(()=>import('./robot-preview.tsx'));
import {WakeWordDialog} from './wake-word-dialog.tsx';
import {TrainedWakeSettings} from './trained-wake.tsx';
import type {VoiceTurn} from '../server/voice-log.ts';
import type {ImuSample,ScanSample,WheelSample} from '../server/hardware.ts';

type State=ReturnType<Robot['state']>&{energy?:{mode:EnergyMode;settings:IdleSettings;cpuMHz?:number;hubWaking?:boolean;hubError?:string};lidar?:{enabled:boolean;powered?:boolean;idle?:boolean;ready:boolean;error?:string};piTerminal?:boolean;imu?:ImuSample|null;wheels?:WheelSample|null;imuRest?:[number,number,number]|null;systemPower?:boolean;driveReady?:boolean;mappingReady?:boolean;teachingMovement?:boolean;movementVersion?:number;
  cpuTemperature?:{celsius:number;observedAt:number}|null};
const energyLabels={active:'Aktiv',lidar:'LiDAR aus',standby:'Standby',deep:'Tiefstandby'};

type VoiceSettings=VoiceStatus;
type VoicePage={turns:VoiceTurn[];next:number|null};
type ChatMessage={role:string;text:string;id?:number}|{tool:VoiceTool};

type MediaItem={id:string;kind:'photo'|'audio';seconds?:number};
type MediaCapabilities={camera:boolean;microphone:boolean;speaker:boolean;simulated:boolean;localTranscription:boolean};
async function api<T=unknown>(path:string,body?:unknown):Promise<T> {
  const response=await fetch('/api/'+path,body===undefined?undefined:{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const result=await response.json();
  if(!response.ok) throw new Error(result.error||response.statusText);
  return result as T;
}

const loadVoltageHistory:React.ComponentProps<typeof VoltageChart>['load']=()=>api('battery-voltage');

const themes=['system','light','dark'] as const;
type Theme=typeof themes[number];
const systemTheme=window.matchMedia('(prefers-color-scheme: dark)');
const compactOverview=window.matchMedia('(max-width: 880px)');
const watchCompactOverview=(update:()=>void)=>{
  compactOverview.addEventListener('change',update);
  return ()=>compactOverview.removeEventListener('change',update);
};
function watchSystemTheme(update:()=>void) {
  systemTheme.addEventListener('change',update);
  return ()=>systemTheme.removeEventListener('change',update);
}
const isSystemDark=()=>systemTheme.matches;
function readTheme():Theme {
  const saved=localStorage.getItem('xplorer-theme');
  return saved==='light'||saved==='dark'?saved:'system';
}

function App() {
  const [state,setState]=useState<(State&{robotName?:string})|null>(null);
  const robotName=state?.robotName??'XPlorer';
  const [nameDraft,setNameDraft]=useState<string|null>(null);
  useEffect(()=>{document.title=robotName;},[robotName]);
  const [token,setToken]=useState('');
  const [loggedIn,setLoggedIn]=useState<boolean|null>(null);
  const [connected,setConnected]=useState(false);
  const [driveAuthorized,setDriveAuthorized]=useState(false);
  const [driveSpeed,setDriveSpeed]=useState<DriveSpeed>(defaultDriveSpeed);
  const currentDriveSpeed=useRef<DriveSpeed>(defaultDriveSpeed);
  const [mappingSpeed,setMappingSpeed]=useState<DriveSpeed>('slow');
  const currentMappingSpeed=useRef<DriveSpeed>('slow');
  const [systemPower,setSystemPower]=useState(false);
  const [powerPending,setPowerPending]=useState(false);
  const [dockPending,setDockPending]=useState(false);
  const [notice,setNoticeState]=useState({text:'',error:false});
  const setNotice=(text:string,error=false)=>setNoticeState({text,error});
  const [prompt,setPrompt]=useState('');
  const [chat,setChat]=useState<ChatMessage[]>([]);
  const [chatThinking,setChatThinking]=useState(false);
  const [voice,setVoice]=useState<VoiceSettings|null>(null);
  const [voicePending,setVoicePending]=useState(false);
  const [testingCloud,setTestingCloud]=useState(false);
  const [view,setView]=useState(()=>dashboardView(window.location.pathname));
  const [mobileChat,setMobileChat]=useState(false);
  const overviewIsCompact=useSyncExternalStore(watchCompactOverview,()=>compactOverview.matches);
  const [capacityDraft,setCapacityDraft]=useState<string|null>(null);
  const [logs,setLogs]=useState<VoicePage>({turns:[],next:null});
  const [logError,setLogError]=useState('');
  const menu=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    const outside=(event:MouseEvent)=>{
      const current=menu.current;
      if(current?.open&&!event.composedPath().includes(current))current.open=false;
    };
    const escape=(event:KeyboardEvent)=>{
      const current=menu.current;
      if(event.key!=='Escape'||!current?.open||event.defaultPrevented)return;
      current.open=false;
      current.querySelector('summary')?.focus();
    };
    document.addEventListener('click',outside,true);
    document.addEventListener('keydown',escape);
    return ()=>{
      document.removeEventListener('click',outside,true);
      document.removeEventListener('keydown',escape);
    };
  },[]);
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
  const [showRobot,setShowRobot]=useState(false);
  const [cameraReady,setCameraReady]=useState(false);
  const [scan,setScan]=useState<ScanSample|null>(null);
  const [theme,setTheme]=useState(readTheme);
  const systemDark=useSyncExternalStore(watchSystemTheme,isSystemDark);
  const resolvedTheme=theme==='system'?(systemDark?'dark':'light'):theme;
  const [speakerVolume,setSpeakerVolume]=useState<number|null>(null);
  const [speakerDraft,setSpeakerDraft]=useState<number|null>(null);
  const ws=useRef<WebSocket|null>(null);
  const repeat=useRef<ReturnType<typeof setInterval>|null>(null);
  useLayoutEffect(()=>{
    document.documentElement.dataset.theme=resolvedTheme;
  },[resolvedTheme]);
  useEffect(()=>localStorage.setItem('xplorer-theme',theme),[theme]);
  useLayoutEffect(()=>{
    const list=messageList.current;
    if(list&&list.scrollHeight>list.clientHeight) list.scrollTop=list.scrollHeight;
  },[chat,chatThinking,view,mobileChat]);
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
    const path=dashboardViews[destination];
    if(window.location.pathname!==path) window.history.pushState(null,'',path);
    setView(destination);
    setNotice('');
    if(menu.current) menu.current.open=false;
    window.scrollTo(0,0);
  };
  useEffect(()=>{
    const restoreView=()=>{
      preview.current?.pause();
      setView(dashboardView(window.location.pathname));
      setNoticeState({text:'',error:false});
      if(menu.current) menu.current.open=false;
    };
    window.addEventListener('popstate',restoreView);
    return ()=>window.removeEventListener('popstate',restoreView);
  },[]);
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
  const run=async(action:()=>Promise<unknown>)=>{try {setNotice('');await action();}catch(error){setNotice(String((error as Error).message),true);}};
  const requestPower=async(action:'poweroff'|'reboot')=>{
    const restart=action==='reboot';
    if(!window.confirm(restart?`Restart ${robotName} now?`:'Shut down the Raspberry Pi now? Use the main switch to disconnect power.')) return;
    setPowerPending(true);
    await run(async()=>{
      try {
        await api('system-power',{action});
        setNotice(`${robotName} is ${restart?'restarting':'shutting down'}.`);
      } catch(error) {
        setPowerPending(false);
        throw error;
      }
    });
  };
  useEffect(()=>{
    if(speakerDraft===null) return;
    let active=true;
    const timer=setTimeout(()=>void api<{percent:number;previewFailed?:boolean}>('speaker-volume',{percent:speakerDraft}).then(result=>{
      if(active) {
        setSpeakerVolume(result.percent);
        setSpeakerDraft(null);
        if(result.previewFailed) setNotice('Volume saved, but the preview sound could not play.',true);
      }
    },error=>{
      if(active) {setSpeakerDraft(null);setNotice(error.message,true);}
    }),250);
    return ()=>{active=false;clearTimeout(timer);};
  },[speakerDraft]);
  const send=useCallback((linear:number,angular:number,setupFloor?:string)=>{
    if(ws.current?.readyState===WebSocket.OPEN) ws.current.send(JSON.stringify({
      linear,angular,setupFloor,speed:setupFloor?currentMappingSpeed.current:currentDriveSpeed.current
    }));
  },[]);
  const repeatFloor=useRef<string|undefined>(undefined);
  const release=useCallback(()=>{
    if(!repeat.current) return;
    clearInterval(repeat.current);
    repeat.current=null;
    send(0,0,repeatFloor.current);
  },[send]);
  const hold=useCallback((linear:number,angular:number,setupFloor?:string)=>{
    if(repeatFloor.current!==setupFloor) release();
    else if(repeat.current) clearInterval(repeat.current);
    repeatFloor.current=setupFloor;
    send(linear,angular,setupFloor);
    repeat.current=setInterval(()=>send(linear,angular,setupFloor),75);
  },[release,send]);
  const setupFloor=state?.setupFloor;
  const driveMapping=useCallback((linear:number,angular:number)=>{
    if(setupFloor) hold(linear,angular,setupFloor);
  },[hold,setupFloor]);

  useEffect(()=>{void api<State>('state').then(value=>{setState(value);setSystemPower(value.systemPower===true);setLoggedIn(true);},()=>setLoggedIn(false));},[]);
  useEffect(()=>{
    if(!loggedIn) return;
    void run(async()=>{await refreshVoice();setCompanion(await api<CompanionSettings>('companion'));setMediaCaps(await api<MediaCapabilities>('media/get-media-capabilities',{}));setSpeakerVolume((await api<{percent:number}>('speaker-volume')).percent);await refreshMedia();});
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
       socket.onclose=()=>{setConnected(false);setDriveAuthorized(false);setChatThinking(false);release();if(!closed) retry=setTimeout(open,1500);};
      socket.onmessage=event=>{
        const {type,data}=JSON.parse(event.data);
         if(type==='state') setState(data);
         if(type==='chat-thinking') setChatThinking(data===true);
         if(type==='drive-authorized') setDriveAuthorized(data===true);
        if(type==='chat-delta') {
          const id=streamingReply.current??++replyId.current;
          streamingReply.current=id;
           setChat(old=>old.some(message=>'id' in message&&message.id===id)?
             old.map(message=>'id' in message&&message.id===id?{...message,text:message.text+data}:message):
             [...old,{id,role:'Explorer',text:data}]);
         }
         if(type==='chat-tool') {
           const tool=data as VoiceTool;
           if(tool.status==='running') streamingReply.current=null;
           setChat(old=>{
             const index=old.findIndex(message=>'tool' in message&&message.tool.id===tool.id);
             if(index<0) return [...old,{tool}];
             const previous=old[index];
             if(!('tool' in previous)) return old;
             return old.with(index,{tool:{...tool,input:tool.input??previous.tool.input}});
           });
         }
         if(type==='chat-error') setChat(old=>old.map(message=>'tool' in message&&message.tool.status==='running'
           ?{tool:{...message.tool,status:'error'}}:message));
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
    if(!loggedIn||!connected||state?.simulated!==false) {setScan(null);return;}
    let current=true;
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {const value=await api<ScanSample|null>('lidar');if(current) setScan(value);}
      catch {if(current) setScan(null);}
      if(current) timer=setTimeout(()=>void poll(),state?.energy?.mode==='deep'?3000:state?.energy?.mode==='standby'?850:220);
    };
    void poll();
    return ()=>{current=false;clearTimeout(timer);};
  },[loggedIn,connected,state?.simulated,state?.energy?.mode]);
  const energy=state?.energy;
  const sleeping=!!energy&&energy.mode!=='active';
  const lidarIdle=state?.lidar?.idle===true;
  const lidarStandby=lidarIdle||energy?.mode==='deep'||!!state?.lidar&&
    (sleeping||!state.lidar.enabled||state.lidar.powered===false);
  const selectedEnergy=lidarIdle?'lidar':energy?.mode??'active';
  const energyOptions=energy&&([
    ['active',true],
    ['lidar',state?.lidar?.enabled&&energy.settings.enabled&&energy.settings.autoLidar&&energy.settings.lidarSeconds>0],
    ['standby',energy.settings.enabled&&energy.settings.autoStandby],
    ['deep',energy.settings.enabled&&energy.settings.autoDeep]
  ] as const).filter(([mode,enabled])=>enabled||mode===selectedEnergy);
  const changeEnergy=(mode:EnergySelection,wakeLidar=true)=>run(async()=>{
    setState(await api<State>('energy',{mode,wakeLidar}));
  });
  useEffect(()=>{if(sleeping)setCameraReady(false);},[sleeping]);
  useEffect(()=>{if(!connected||state?.mode==='autonomous') release();},[connected,state?.mode]);

  if(loggedIn===null) return <main><p role="status">Connecting…</p></main>;
  if(!loggedIn) return <main className="login"><img className="login-mascot" src={mascot} alt=""/><h1>Robot dashboard</h1><form onSubmit={event=>{event.preventDefault();void run(async()=>{
    await api('login',{token});setToken('');setLoggedIn(true);
  });}}><label>LAN access token<input type="password" autoComplete="current-password" value={token} onChange={event=>setToken(event.target.value)} required/></label><button>Connect</button></form>{notice.text&&<p role="alert">{notice.text}</p>}</main>;

  const mode=(mode:Mode)=>run(async()=>{release();setState(await api<State>('mode',{mode}));});
  const hardwareDrive=state?.simulated===false&&driveAuthorized;
  const canDrive=connected&&state?.mode==='remote'&&state.job?.status!=='running'&&state.job?.status!=='paused'&&(state.simulated||hardwareDrive&&state.driveReady===true);
  const driveStatus=!connected?'Connecting…':state?.simulated?'Drive controls unavailable':
    sleeping?'Standby · im Energiemenü auf Aktiv wechseln':!driveAuthorized?'Drive requires local network':'Motor controller offline';
  const keypadProps={
    status:driveStatus,speed:hardwareDrive?driveSpeed:undefined,
    changeSpeed:(speed:DriveSpeed)=>{currentDriveSpeed.current=speed;setDriveSpeed(speed);},
    start:hold,stop:release
  };
  const viewMenu=<details ref={menu} className="view-menu">
          <summary className="icon-button" aria-label="Menu" title="Menu"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></summary>
          <nav aria-label="Dashboard views">{(Object.keys(dashboardViews) as View[]).filter(destination=>destination!=='Overview'&&(destination!=='Pi terminal'||state?.piTerminal)).map(destination=><button key={destination} aria-current={view===destination?'page':undefined} onClick={()=>navigate(destination)}>{destination}</button>)}
            <div className="theme-picker" role="group" aria-label="Color theme">
              {themes.map(option=><button type="button" key={option} aria-pressed={theme===option}
                onClick={()=>setTheme(option)}>{option[0].toUpperCase()+option.slice(1)}</button>)}
            </div>
          </nav>
        </details>;
  function sendChat(){
    const text=prompt.trim();
    if(!text)return;
    setChat(old=>[...old,{role:'You',text}]);
    setPrompt('');
    void run(()=>api('chat',{prompt:text}));
  }
  function easyChat(){
    const reply=chat.findLast(message=>'role' in message&&message.role==='Explorer');
    const user=chat.findLast(message=>'role' in message&&(message.role==='Voice'||message.role==='You'));
    const output=notice.error?notice.text:chatThinking?'Ich denke nach …':reply&&'text' in reply?reply.text:'Hi :)';
    const phase=connected?voice?.phase:undefined;
    const hearing=phase==='wake'||phase==='capturing'||phase==='transcribing';
    const listeningText=phase==='wake'
      ?voice?.lastEvent?.word?`„${voice.lastEvent.word}“ erkannt`:'Wakeword erkannt'
      :phase==='capturing'?'Ich höre zu …':'Ich schreibe mit …';
    const input=hearing?listeningText:user&&'text' in user?user.text:'';
    return <div className="easy-chat">
      <div className="easy-conversation" aria-label="Letzter Dialog">
        <div className="easy-user-line">
          {input&&<div className="easy-bubble user" data-listening={hearing}>
            {hearing&&<span className="easy-listening-dot" aria-hidden="true"/>}
            <EasyReply key={input} label={hearing?'Spracherkennung':'Du'} text={input}/>
          </div>}
        </div>
        <div className="easy-bubble robot"><EasyReply key={output} label={robotName} text={output}/></div>
      </div>
      <form onSubmit={event=>{event.preventDefault();sendChat()}}>
        <input aria-label={`Nachricht an ${robotName}`} placeholder={`Frag ${robotName} …`} value={prompt} onChange={event=>setPrompt(event.target.value)} maxLength={4000}/>
        <button aria-label="Senden" disabled={!connected||!prompt.trim()||chatThinking}>↑</button>
      </form>
    </div>;
  }
  function positionHeaderPopover(event:React.ToggleEvent<HTMLDivElement>){
    if(event.newState!=='open'||CSS.supports('top','anchor(bottom)'))return;
    const popover=event.currentTarget;
    const button=popover.previousElementSibling!.getBoundingClientRect();
    popover.style.inset=`${button.bottom+6}px ${Math.max(8,document.documentElement.clientWidth-button.right)}px auto auto`;
  }
  const headerTools=<>
        {energy?.hubWaking?<span role="status" title={energy.hubError}>{energy.hubError?'USB-Hub nicht bereit':'USB-Hub startet …'}</span>:
        <label className="global-volume" title="Robot volume">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/></svg>
          <input aria-label="Robot volume" type="range" min="0" max="100" value={speakerDraft??speakerVolume??30}
            style={{'--volume':`${speakerDraft??speakerVolume??30}%`} as React.CSSProperties}
            disabled={sleeping||speakerVolume===null||(!mediaCaps?.speaker&&!state?.simulated)} onChange={event=>setSpeakerDraft(event.target.valueAsNumber)}/>
          <output>{speakerDraft??speakerVolume??'—'}%</output>
        </label>}
        <BatteryIndicator telemetry={connected?state?.telemetry??null:null} estimated={state?.simulated===false}
          mode={selectedEnergy} modeLabel={energy?energyLabels[selectedEnergy]:undefined} positionPopover={positionHeaderPopover}>
          {energy&&<div className="battery-modes" role="group" aria-label="Energiemodus">
            {energyOptions?.map(([mode])=><button type="button" key={mode}
              aria-current={selectedEnergy===mode?'true':undefined} disabled={!connected||selectedEnergy===mode}
              onClick={event=>{
                 event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
                void changeEnergy(mode);
              }}>{energyLabels[mode]}{selectedEnergy===mode&&<span aria-hidden="true">✓</span>}</button>)}
          </div>}
        </BatteryIndicator>
        <button type="button" className="icon-button theme-toggle" role="switch" aria-label="Dark mode"
          aria-checked={resolvedTheme==='dark'} title={resolvedTheme==='dark'?'Switch to light mode':'Switch to dark mode'}
          onClick={()=>setTheme(resolvedTheme==='dark'?'light':'dark')}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {resolvedTheme==='dark'?<><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42"/></>:
              <path d="M20.9 13A9 9 0 1 1 11 3.1a7 7 0 0 0 9.9 9.9Z"/>}
          </svg>
        </button>
        {(view==='Overview'||view==='Cockpit')&&<>
          <button type="button" className="icon-button power-trigger" aria-label="Power options" title="Power options"
            popoverTarget="overview-power" disabled={!connected||powerPending}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M12 3v9m-4.9-6a8 8 0 1 0 9.8 0"/>
            </svg>
          </button>
          <div id="overview-power" className="header-popover power-popover" popover="auto" role="group" aria-label="Power options"
            onBeforeToggle={positionHeaderPopover}
            onClick={event=>{if(event.target instanceof HTMLButtonElement) event.currentTarget.hidePopover();}}>
            <button type="button"
              disabled={!connected||dockPending||powerPending||!state?.revision||state.mode==='setup'||state.lease||
                state.job?.status==='running'||state.job?.status==='paused'}
              onClick={()=>void run(async()=>{
                setDockPending(true);
                try{await api('command/dock',{revision:state?.revision});}
                finally{setDockPending(false);}
              })}>⚡ Zur Ladestation fahren</button>
            {systemPower&&<>
              <button type="button" disabled={!connected||powerPending} onClick={()=>void requestPower('reboot')}>Reboot</button>
              <button type="button" disabled={!connected||powerPending} onClick={()=>void requestPower('poweroff')}>Shutdown</button>
            </>}
          </div>
        </>}
  </>;
  const ready=state?.simulated?state.mode==='autonomous':canDrive&&(state?.lidar?.ready??true);
  const job=state?.job;
  const navigating=job&&['navigate-to','navigate-point','drive-distance','dock'].includes(job.action);
  const status=!connected?'Offline':job?.status==='paused'&&navigating?'Pausiert':
    job?.status==='running'&&navigating?'Unterwegs':job?.status==='running'||job?.status==='paused'?'Beschäftigt':
    !state?.revision?'Keine aktive Karte':!state.pose?'Position unbekannt':!ready?'Fahren nicht verfügbar':'Bereit';
  const listening=connected&&voice?.enabled&&voice.available
    ?energy?.mode==='deep'?'Mikrofon pausiert':voice.ready&&voice.words.length&&voice.phase==='idle'?'Listening active':wakeStatus(voice)
    :null;
  const statusLabel=view==='Cockpit'
    ?`${state?.lastRoom??'Raum unbekannt'} · ${sleeping?energyLabels[energy.mode]:lidarIdle?'LiDAR in Standby':status}`
    :`${state?.simulated?'Simulator':'Hardware'} · ${connected?'Connected':'Reconnecting'}${listening?` · ${listening}`:''}`;
  return <RobotName.Provider value={robotName}>
    <div className="dashboard" data-view={view}>
    <header className="easy-head">
      {viewMenu}
      <div className="easy-title">
        <strong title={robotName}>{robotName}</strong>
        <div title={statusLabel} role="status"><i style={{background:connected?'#21b284':'#aaa'}}/>{statusLabel}</div>
      </div>
      {headerTools}
    </header>
    {view==='Cockpit'?<main className="easy"><Easy chat={easyChat()} key={state?.revision??'none'} state={state} connected={connected} api={api}
       status={status} sleeping={sleeping} scan={connected?scan:null} lidarStandby={lidarStandby} lidarIdle={lidarIdle}
        wakeDrive={()=>void changeEnergy('active',false)} theme={resolvedTheme} ready={ready}
      controls={<DriveKeypad {...keypadProps} enabled={canDrive} keyboardWhenHidden/>} canDrive={canDrive}/></main>:
    <main className={view==='Overview'?'overview-main':undefined}>
      {notice.text&&<div role={notice.error?'alert':'status'} className={view==='Overview'?`toast${notice.error?' toast-error':''}`:'inline-notice'}>
        <span>{notice.text}</span><button aria-label="Dismiss message" onClick={()=>setNotice('')}>×</button>
      </div>}
        {view==='Overview'&&<div className="overview-shell">
         {hardwareDrive&&<p className="motor-pwm">
           Left PWM: {state?.wheels?.motorDuty?.[0]??'—'} · Right PWM: {state?.wheels?.motorDuty?.[1]??'—'} / 255
         </p>}
        <nav className="mobile-overview" aria-label="Overview panels">
          <button aria-pressed={!mobileChat} onClick={()=>setMobileChat(false)}>Live</button>
          <button aria-pressed={mobileChat} onClick={()=>setMobileChat(true)}>Chat</button>
        </nav>
        <div className="overview-layout" data-mobile-chat={mobileChat}>
        <section className="overview-content" aria-label="Live overview">
          <div className="card-title overview-title"><h1>Overview</h1></div>
      <div className="overview">
        <div className="sensor-pane overview-camera"><div className="card-title"><h2>Camera</h2><span>{showRobot?'3D':sleeping?'Pausiert':connected&&cameraReady?'Live':camera?'Connecting':''}</span>
          {camera&&<button onClick={()=>{setCameraReady(false);setShowRobot(!showRobot);}}>{showRobot?'Kamera':'3D-Modell'}</button>}</div>
          <div className="sensor-frame">
            {sleeping&&!showRobot?<div className="sensor-placeholder">Kamera pausiert</div>:camera&&!showRobot?<img className="video camera-panel" src="/api/camera" alt="Live camera" onLoad={()=>setCameraReady(true)} onError={()=>{setCamera(false);setCameraReady(false);}}/>:
              <div className="sensor-placeholder robot-placeholder">
                <React.Suspense fallback={<span>3D …</span>}><RobotPreview/></React.Suspense>
                {!camera&&<div>Kamera offline <button onClick={()=>{setShowRobot(false);setCamera(true);}}>Verbinden</button></div>}
              </div>}
          </div>
           <DriveKeypad {...keypadProps} enabled={canDrive&&!(overviewIsCompact&&mobileChat)}/>
        </div>
         <OverviewMap state={state} api={api} theme={resolvedTheme} connected={connected} openMap={()=>navigate('Map')}
           canNavigate={state?.simulated?state.mode==='autonomous':hardwareDrive&&state?.mode==='remote'&&state.driveReady===true}/>
      </div>
        {!state?.simulated&&state?.job&&!['navigate-to','navigate-point','drive-distance','dock'].includes(state.job.action)&&
          <p className="overview-job" role="status">{state.job.action} · {state.job.status} {state.job.detail}</p>}
        </section>
        <section className="chat-panel" aria-label={`Chat with ${robotName}`}><div className="card-title chat-title"><h2>Chat</h2>
         </div><div className="messages" role="log" ref={messageList}><p><strong>{robotName}</strong> Hi :)</p>{chat.map((message,index)=>
           'tool' in message?<details key={message.tool.id} className="chat-tool">
             <summary>{message.tool.name}</summary>
             <div className="chat-tool-details">
               <span>{message.tool.status}</span>
               {message.tool.input&&<><strong>Input</strong><pre>{message.tool.input}</pre></>}
               {message.tool.result&&<><strong>Result</strong><pre>{message.tool.result}</pre></>}
             </div>
           </details>:<p key={index}><strong>{message.role==='Explorer'?robotName:message.role}</strong> {message.text}</p>)}
           {chatThinking&&<div className="chat-thinking" role="status" aria-label={`${robotName} is thinking`}>
             <span aria-hidden="true"/><span aria-hidden="true"/><span aria-hidden="true"/>
           </div>}
         </div>
          <form onSubmit={event=>{event.preventDefault();sendChat()}}>
            <input aria-label="Message" value={prompt} onChange={event=>setPrompt(event.target.value)} maxLength={4000} placeholder={`Ask ${robotName}…`}/><button>Send</button>
          </form>
        </section>
      </div></div>}
      <div hidden={view!=='Map'}>{state&&<MapWorkspace api={api} state={state} connected={connected} theme={resolvedTheme} visible={view==='Map'} onState={setState}
         driveAuthorized={driveAuthorized} startDriving={driveMapping} stopDriving={release} canDrive={canDrive} driveRemote={hold}
         speed={mappingSpeed} changeSpeed={speed=>{currentMappingSpeed.current=speed;setMappingSpeed(speed);}}/>}</div>
      {view==='Sensors'&&state?.simulated&&<nav aria-label="Driving mode">
          <button aria-pressed={state?.mode==='remote'} onClick={()=>void mode('remote')}>Remote</button>
          <button aria-pressed={state?.mode==='autonomous'} disabled={!state?.provider||!state.simulated} onClick={()=>void mode('autonomous')}>Autonomous</button>
          <button onClick={()=>navigate('Map')}>Map setup</button>
        </nav>}
      {view==='Sensors'&&state?.job&&<p role="status">{state.job.action} · {state.job.status} {state.job.detail} {state.job.displacement?.toFixed(2)} {state.job.displacement!==undefined?'m':''}</p>}
      {view==='Sensors'&&state?.batteryHelp&&<p role="status">Low battery. Place {robotName} on the charging dock.</p>}
      {state?.piTerminal&&<div hidden={view!=='Pi terminal'}><PiTerminal/></div>}
      {view==='Pi terminal'&&!state?.piTerminal&&<p>The Pi terminal is unavailable on this dashboard.</p>}
       {view==='Sensors'&&<>
          <section className="sensor-pane">
            <div className="card-title"><h2>LiDAR</h2>{(lidarIdle||sleeping&&state?.lidar?.enabled)&&
              <button type="button" disabled={!connected} onClick={()=>void changeEnergy('active')}>LiDAR einschalten</button>}</div>
            <LidarView scan={connected&&!lidarStandby?scan:null} unavailable={lidarStandby?'LiDAR in Standby':undefined}/>
          </section>
        <dl className="sensor-summary">
          <div><dt>Voltage</dt><dd>{state?.telemetry.voltage==null?'—':`${state.telemetry.voltage.toFixed(4)} V`}</dd></div>
          <div><dt>Current</dt><dd>{state?.telemetry.current==null?'—':`${state.telemetry.current.toFixed(3)} A`}</dd></div>
          <div><dt>Floor</dt><dd>{state?.floor??'Unknown'}</dd></div>
          <div><dt>Pose</dt><dd>{state?.pose?[state.pose.x,state.pose.y,state.pose.heading].map(n=>n.toFixed(2)).join(' / '):'Unresolved'}</dd></div>
        </dl>
      </>}
      <div className="encoder-row" hidden={view!=='Sensors'}>
        <WheelPath wheels={connected?state?.wheels??null:null}
          controls={view==='Sensors'&&<DriveKeypad {...keypadProps} enabled={canDrive}/>}/>
        {view==='Sensors'&&<WheelTelemetry wheels={connected?state?.wheels??null:null}/>}
      </div>
      {view==='Sensors'&&<>
        {state?.simulated===false&&<VoltageChart connected={connected} load={loadVoltageHistory}/>}
        <ImuChart sample={connected?state?.imu??null:null}/>
        <TemperatureChart sample={connected?state?.imu??null:null} cpu={connected?state?.cpuTemperature??null:null}
          wheels={connected?state?.wheels??null:null}/>
      </>}
       {view==='Settings'&&<>
        {state?.chargingSettings&&<section className="energy-settings"><h2>Ladungserkennung</h2>
          <p>Diese Werte gelten für die Ladeanzeige und die Kontaktbestätigung beim Andocken.</p>
          <form key={JSON.stringify(state.chargingSettings)} onSubmit={event=>{
            event.preventDefault();
            const fields=new FormData(event.currentTarget);
            void run(async()=>{
              await api('charging/settings',{
                netChargeAmps:Number(fields.get('netChargeAmps')),
                detectUnderLoad:fields.has('detectUnderLoad'),
                currentDropAmps:Number(fields.get('currentDropAmps')),
                voltageRise:Number(fields.get('voltageRise')),
                confirmSeconds:Number(fields.get('confirmSeconds')),
                relieveSound:fields.has('relieveSound')
              });
              setNotice('Ladungserkennung gespeichert.');
            });
          }}>
            <fieldset><legend>Bestätigung</legend>
              <label>Strom in den Akku ab <input type="number" name="netChargeAmps" required min=".01" max="5" step=".01" defaultValue={state.chargingSettings.netChargeAmps}/> A</label>
              <label>Bestätigungsdauer <input type="number" name="confirmSeconds" required min="1" max="8" step=".1" defaultValue={state.chargingSettings.confirmSeconds}/> s</label>
            </fieldset>
            <fieldset><legend>Erkennung unter Last</legend>
              <label><input type="checkbox" name="detectUnderLoad" defaultChecked={state.chargingSettings.detectUnderLoad}/> Ladekontakt auch bei weiter entladendem Akku erkennen</label>
              <label>Entladestrom sinkt um mindestens <input type="number" name="currentDropAmps" required min=".05" max="5" step=".01" defaultValue={state.chargingSettings.currentDropAmps}/> A</label>
              <label>Akkuspannung steigt gleichzeitig um mindestens <input type="number" name="voltageRise" required min=".05" max="2" step=".01" defaultValue={state.chargingSettings.voltageRise}/> V</label>
            </fieldset>
            <label><input type="checkbox" name="relieveSound" defaultChecked={state.chargingSettings.relieveSound}/> „Ahhh“ bei erkanntem Ladekontakt abspielen</label>
            <button disabled={!connected}>Ladungserkennung speichern</button>
          </form>
        </section>}
        {state?.dockingSettings&&<section className="energy-settings"><h2>Ladestation</h2>
         <p>Beide Auslöser lassen sich unabhängig aktivieren. Der Roboter fährt eine erreichbare Ladestation auf der aktuellen Karte an.</p>
         <form key={JSON.stringify(state.dockingSettings)} onSubmit={event=>{
           event.preventDefault();
           const fields=new FormData(event.currentTarget);
           void run(async()=>{
             await api('docking/settings',{
               lowBatteryEnabled:fields.has('lowBatteryEnabled'),batteryPercent:Number(fields.get('batteryPercent')),
               idleEnabled:fields.has('idleEnabled'),idleMinutes:Number(fields.get('idleMinutes'))
             });
             setNotice('Ladeoptionen gespeichert.');
           });
         }}>
           <fieldset><legend>Akkustand</legend>
             <label><input type="checkbox" name="lowBatteryEnabled" defaultChecked={state.dockingSettings.lowBatteryEnabled}/> Bei niedrigem Akku automatisch laden</label>
             <label>Bei oder unter <input aria-label="Akkuschwelle in Prozent" type="number" name="batteryPercent" required min="1" max="100" defaultValue={state.dockingSettings.batteryPercent}/> %</label>
           </fieldset>
           <fieldset><legend>Inaktivität</legend>
             <label><input type="checkbox" name="idleEnabled" defaultChecked={state.dockingSettings.idleEnabled}/> Bei Inaktivität automatisch laden</label>
             <label>Nach <input aria-label="Inaktivität in Minuten" type="number" name="idleMinutes" required min="1" max="1440" defaultValue={state.dockingSettings.idleMinutes}/> Minuten</label>
           </fieldset>
           <button disabled={!connected}>Ladeoptionen speichern</button>
         </form>
       </section>}
       {state?.lidar&&<section><h2>LiDAR</h2>
        <label><input type="checkbox" checked={state.lidar.enabled} disabled={!connected} onChange={event=>{
          const enabled=event.currentTarget.checked;
          void run(async()=>setState(await api<State>('lidar/power',{enabled})));
        }}/> LiDAR im aktiven Betrieb einschalten</label>
        <p role="status">{state.lidar.error??(state.lidar.ready?'Bereit':state.lidar.powered?'Warte auf Scans …':'Aus')}</p>
        <p>In beiden Standby-Modi ist der LiDAR aus. Beim Aufwecken startet er automatisch, wenn der Schalter aktiv ist. Ohne LiDAR ist die Fahrsteuerung gesperrt.</p>
      </section>}
       {energy&&<section className="energy-settings"><h2>Energiesparen</h2>
         <p>Aktueller Modus: <strong>{energyLabels[selectedEnergy]}</strong> {energy.cpuMHz&&`· CPU bis ${energy.cpuMHz} MHz`}</p>
         {energy.hubError&&<p role="status">{energy.hubError}</p>}
         <p className="muted">Aktivierte Modi starten nach der eingestellten Inaktivität und sind auch oben im Energiemenü auswählbar. Deaktivierte Modi werden übersprungen.</p>
         <form key={JSON.stringify(energy.settings)} onSubmit={event=>{
           event.preventDefault();
           const data=new FormData(event.currentTarget);
           const settings:IdleSettings={
             enabled:true,standby:Number(data.get('standby')),deep:Number(data.get('deep')),
             autoStandby:data.has('autoStandby'),autoDeep:data.has('autoDeep'),
             lidarSeconds:state?.lidar?Number(data.get('lidarSeconds')):energy.settings.lidarSeconds,
             autoLidar:state?.lidar?data.has('autoLidar'):energy.settings.autoLidar
           };
           void run(async()=>{
             setState(await api<State>('energy/settings',settings));
             setNotice('Energiesparoptionen gespeichert.');
           });
         }}>
           {state?.lidar&&<fieldset>
             <legend>LiDAR aus</legend>
             <p className="muted">Nur der LiDAR schaltet ab. Kamera und Mikrofon bleiben aktiv.</p>
             <label><input type="checkbox" name="autoLidar" defaultChecked={energy.settings.enabled&&energy.settings.autoLidar&&energy.settings.lidarSeconds>0}/> LiDAR aus aktivieren</label>
             <label>Nach <input type="number" required min="30" max="3600" name="lidarSeconds" defaultValue={energy.settings.lidarSeconds||60} aria-label="LiDAR aus nach Sekunden"/> Sekunden</label>
           </fieldset>}
           <fieldset>
             <legend>Standby</legend>
             <p className="muted">{state?.lidar?'Kamera pausiert, LiDAR aus.':'Kamera pausiert.'} Das Mikrofon hört weiter auf das Weckwort.</p>
             <label><input type="checkbox" name="autoStandby" defaultChecked={energy.settings.enabled&&energy.settings.autoStandby}/> Standby aktivieren</label>
             <label>Nach <input type="number" required min="1" max="1439" name="standby" defaultValue={energy.settings.standby} aria-label="Standby nach Minuten"/> Minuten</label>
           </fieldset>
           <fieldset>
             <legend>Tiefstandby</legend>
             <p className="muted">Zusätzlich pausiert das Mikrofon. Aufwecken ist über das Dashboard möglich.</p>
             <label><input type="checkbox" name="autoDeep" defaultChecked={energy.settings.enabled&&energy.settings.autoDeep}/> Tiefstandby aktivieren</label>
             <label>Nach <input type="number" required min="1" max="1440" name="deep" defaultValue={energy.settings.deep} aria-label="Tiefstandby nach Minuten"/> Minuten</label>
           </fieldset>
           <button disabled={!connected}>Energiesparoptionen speichern</button>
         </form>
       </section>}
      <section><h2>Robot name</h2>
        <form onSubmit={event=>{event.preventDefault();void run(async()=>{
          const {name}=await api<{name:string}>('robot-name',{name:nameDraft?.trim()});
          setState(old=>old&&{...old,robotName:name});
          setNameDraft(null);
          setNotice('Robot name saved');
        });}}>
          <label>Name <input required maxLength={32} value={nameDraft??robotName} onChange={event=>setNameDraft(event.target.value)}/></label>
          <button disabled={!nameDraft?.trim()||nameDraft.trim()===robotName}>Save name</button>
        </form>
      </section>
      <section className="workspace"><h2>Appearance</h2>
        <label>Theme <select value={theme} onChange={event=>setTheme(event.target.value as Theme)}>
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
        <p className="muted">Dashboard runtime is estimated from the pack voltage trend, independently of pack capacity.</p>
      </section>}
      <section><h2>Companion</h2>
        <form onSubmit={event=>{event.preventDefault();void run(async()=>{setCompanion(await api<CompanionSettings>('companion',companion));setNotice('Companion settings saved');});}}>
          <label>Response style <input value={companion.personality} maxLength={500} onChange={event=>setCompanion({...companion,personality:event.target.value})}/></label>
          <label><input type="checkbox" checked={companion.greeting} onChange={event=>setCompanion({...companion,greeting:event.target.checked})}/> Idle greeting in simulator</label>
          <label>Abstand zu Bewegung (cm) <input type="number" required min={30} max={120} step={1} value={companion.motionDistanceCm||''} onChange={event=>setCompanion({...companion,motionDistanceCm:Number(event.target.value)})}/></label>
           <small className="muted">30–120 cm ab LiDAR · Standard 40 cm. Der Kollisionsschutz bleibt aktiv.</small>
           <label>Wartezeit ohne Fahrfortschritt (Sek.) <input type="number" required min={5} max={120} step={1} value={companion.noProgressSeconds||''}
             onChange={event=>setCompanion({...companion,noProgressSeconds:Number(event.target.value)})}/></label>
           <small className="muted">Standard 22 Sekunden. Danach stoppt die Navigation und fragt, falls verfügbar, den Agenten.</small>
          <label>Low battery (%) <input type="number" min={5} max={40} value={companion.lowBattery} onChange={event=>setCompanion({...companion,lowBattery:Number(event.target.value)})}/></label>
          <button>Save settings</button>
        </form>
      </section>
      <CronSettings api={api}/>
      <SkillSettings api={api}/>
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
          Wake words always stay local. {voice?.transcriptionMode==='openai'&&voice.cloudAvailable
            ?`Commands: OpenAI (${voice.cloudModel}) with local fallback.`
            :'Commands: local. OpenAI is not active.'}
          {voice?.lastEvent?.source&&<><br/>Last command: {{local:'Local',openai:'OpenAI',fallback:'Local fallback'}[voice.lastEvent.source]} · {new Date(voice.lastEvent.at).toLocaleTimeString()}</>}
        </p>
        {voice?.transcriptionMode==='openai'&&voice.cloudAvailable&&<div>
          <button type="button" disabled={voicePending||testingCloud} onClick={()=>{
            setTestingCloud(true);
            void run(async()=>{
              try {setVoice(await api<VoiceSettings>('voice/openai/test',{}));}
              finally {setTestingCloud(false);}
            });
          }}>{testingCloud?'Testing…':'Test OpenAI'}</button>
          <p className="muted">Uses saved settings and a short synthetic clip. No microphone or robot actions. API charges may apply.</p>
          <p role="status">{testingCloud?'Checking transcription…':voice.cloudTest
            ?<><strong>{voice.cloudTest.error?`Test failed: ${voice.cloudTest.error}`:'Test passed: phrase recognized'}</strong> · {new Date(voice.cloudTest.at).toLocaleString()}</>
            :'Not tested yet.'}</p>
        </div>}
        {voice&&<form className="openai-settings" onSubmit={event=>{
          event.preventDefault();
          const form=event.currentTarget;
          const fields=new FormData(form);
          const remove=event.nativeEvent instanceof SubmitEvent&&event.nativeEvent.submitter?.id==='remove-openai-key';
          const apiKey=String(fields.get('apiKey')??'').trim();
          setVoicePending(true);
          void run(async()=>{
            try {
              setVoice(await api<VoiceSettings>('voice/openai',{
                model:fields.get('model'),language:fields.get('language'),apiKey:remove?null:apiKey||undefined
              }));
              const keyInput=form.elements.namedItem('apiKey');
              if(keyInput instanceof HTMLInputElement) keyInput.value='';
              setNotice(remove?'Saved OpenAI key removed':'OpenAI settings saved');
            } finally {setVoicePending(false);}
          });
        }}>
          <div className="openai-settings-heading">
            <h3>OpenAI transcription</h3>
            <details>
              <summary aria-label="Where to get an OpenAI API key" title="Where to get an OpenAI API key">ⓘ</summary>
              <p>Sign in to the <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">OpenAI API platform</a>,
                choose your project, and select <strong>Create new secret key</strong>. Copy the key here and save.
                The API has separate <a href="https://platform.openai.com/settings/organization/billing/overview" target="_blank" rel="noreferrer">billing settings</a> from ChatGPT.</p>
            </details>
          </div>
          <fieldset disabled={voicePending}>
            <label>API key
              <input name="apiKey" type="password" autoComplete="new-password" maxLength={512} spellCheck={false}
                placeholder={voice.cloudKeySource?'Enter a replacement key':'sk-…'} aria-describedby="openai-key-status"/>
            </label>
            <p id="openai-key-status" className="muted">{voice.cloudKeySource==='dashboard'
              ?'An API key is saved on the robot.' :voice.cloudKeySource==='environment'
                ?'The robot is using an API key from its service environment.' :'No API key configured.'}</p>
            <label>Model
              <select name="model" key={voice.cloudModel} defaultValue={voice.cloudModel}>
                <option value="whisper-1">Whisper (whisper-1)</option>
                <option value="gpt-transcribe">GPT Transcribe</option>
                <option value="gpt-4o-transcribe">GPT-4o Transcribe</option>
                <option value="gpt-4o-mini-transcribe">GPT-4o Mini Transcribe</option>
              </select>
            </label>
            <label>Transcription language
              <select name="language" key={voice.cloudLanguage} defaultValue={voice.cloudLanguage}>
                <option value="match">Match local speech model</option>
                <option value="auto">Detect automatically</option>
                <option value="en">English</option>
                <option value="de">Deutsch</option>
              </select>
            </label>
            <div className="openai-settings-actions">
              <button>Save OpenAI settings</button>
              {voice.cloudKeySource==='dashboard'&&<button id="remove-openai-key">Remove saved API key</button>}
            </div>
          </fieldset>
        </form>}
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
        {voice?.trainedWake&&<TrainedWakeSettings profile={voice.trainedWake}
          disabled={!voice.available||state?.simulated===true||voicePending||!!mediaActivity}
          save={async settings=>setVoice(await api<VoiceSettings>('voice/trained/settings',settings))}/>}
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
          <button aria-label={`Play ${sound} on ${robotName}`} disabled={(!mediaCaps?.speaker&&!state?.simulated)||!!mediaActivity}
            onClick={()=>void run(()=>api('media/play-sound',{sound}))}>Play on {robotName}</button>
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
              <button disabled={!mediaCaps?.speaker||!!mediaActivity} onClick={()=>void run(()=>api('media/play-audio',{id:item.id}))}>Play on {robotName}</button>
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
    </main>}
    </div>
  </RobotName.Provider>;
}

createRoot(document.getElementById('root')!).render(<App/>);
