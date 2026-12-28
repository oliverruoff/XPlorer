/// <reference types="vite/client" />
import React,{useCallback,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import type {CompanionSettings,Mode} from '../server/schema.ts';
import type {Box} from '../server/vision.ts';
import type {Robot} from '../server/robot.ts';
import type {EnergyMode,EnergySelection,IdleSettings} from '../server/standby.ts';
import {soundCues,type SoundCue} from '../server/media-schema.ts';
import {CronSettings} from './cron-settings.tsx';
import {SkillSettings} from './skill-settings.tsx';
import {SettingsForm,SettingsGroup,SettingsPage} from './settings-page.tsx';
import {BackupSettings} from './backup-settings.tsx';
import {defaultChat,defaultCompanion,reasoningLevels,type ChatSettings} from '../server/schema.ts';
import {RobotName} from './robot-name.ts';
import '@fontsource-variable/roboto/wght.css';
import './style.css';
import './drive-keys.css';
import mascot from './assets/xplorer-mascot.png';
import {LidarView} from './live-sensors.tsx';
import {LiveAudio} from './live-audio.tsx';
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
import {DriveJoystick} from './drive-joystick.tsx';
import {VoiceHistory,wakeStatus,type VoiceStatus} from './voice-history.tsx';
import {VoiceCheck,voiceNames} from './voice-check.tsx';
import {MapWorkspace} from './map-workspace.tsx';
import {Easy,EasyReply} from './easy.tsx';
import {OverviewMap} from './overview-map.tsx';
const RobotPreview=React.lazy(()=>import('./robot-preview.tsx'));
import {WakeWordDialog} from './wake-word-dialog.tsx';
import {TrainedWakeSettings} from './trained-wake.tsx';
import type {VoiceTurn} from '../server/voice-log.ts';
import type {ImuSample,ScanSample,WheelSample} from '../server/hardware.ts';

type State=ReturnType<Robot['state']>&{energy?:{mode:EnergyMode;settings:IdleSettings;cpuMHz?:number;hubWaking?:boolean;hubError?:string};lidar?:{enabled:boolean;powered?:boolean;idle?:boolean;ready:boolean;error?:string};piTerminal?:boolean;imu?:ImuSample|null;wheels?:WheelSample|null;imuRest?:[number,number,number]|null;systemPower?:boolean;driveReady?:boolean;mappingReady?:boolean;teachingMovement?:boolean;movementVersion?:number;
  cpuTemperature?:{celsius:number;observedAt:number}|null;
  localization?:{mode:'uninitialized'|'fused'|'dead_reckoning'|'recovering';imuUsed:boolean;lidarRangesAvailable:boolean}};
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
  useEffect(()=>{document.title=robotName;},[robotName]);
  const [password,setPassword]=useState('');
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
  const [objects,setObjects]=useState<Box[]|null>(null);
  useEffect(()=>{
    if(!objects)return;
    const timeout=setTimeout(()=>setObjects(null),700);
    return ()=>clearTimeout(timeout);
  },[objects]);
  const [voice,setVoice]=useState<VoiceSettings|null>(null);
  const [voicePending,setVoicePending]=useState(false);
  const [testingCloud,setTestingCloud]=useState(false);
  const [view,setView]=useState(()=>dashboardView(window.location.pathname));
  const [dockLearningName,setDockLearningName]=useState<string|null>(null);
  const [mobileChat,setMobileChat]=useState(false);
  const overviewIsCompact=useSyncExternalStore(watchCompactOverview,()=>compactOverview.matches);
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
  const [heart,setHeart]=useState(0);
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
  type ChatConfig=ChatSettings & {models:{id:string;levels:string[]}[]};
  const [chatConfig,setChatConfig]=useState<ChatConfig|null>(null);
  const [modelInput,setModelInput]=useState('');
  const modelLevels=chatConfig?.models.find(m=>m.id===(modelInput||chatConfig.model))?.levels;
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
  const send=useCallback((linear:number,angular:number,setupFloor?:string,dockCreep?:boolean,stickSpeed?:DriveSpeed)=>{
    if(ws.current?.readyState===WebSocket.OPEN) ws.current.send(JSON.stringify({
      linear,angular,setupFloor,dockCreep,joystick:stickSpeed?true:undefined,
      speed:stickSpeed??(setupFloor?currentMappingSpeed.current:currentDriveSpeed.current)
    }));
  },[]);
  const steer=useCallback((linear:number,angular:number,speed:DriveSpeed)=>send(linear,angular,undefined,undefined,speed),[send]);
  const repeatFloor=useRef<string|undefined>(undefined);
  const release=useCallback(()=>{
    if(!repeat.current) return;
    clearInterval(repeat.current);
    repeat.current=null;
    send(0,0,repeatFloor.current);
  },[send]);
  const hold=useCallback((linear:number,angular:number,setupFloor?:string,dockCreep?:boolean)=>{
    if(repeatFloor.current!==setupFloor) release();
    else if(repeat.current) clearInterval(repeat.current);
    repeatFloor.current=setupFloor;
    send(linear,angular,setupFloor,dockCreep);
    repeat.current=setInterval(()=>send(linear,angular,setupFloor,dockCreep),75);
  },[release,send]);
  const setupFloor=state?.setupFloor;
  const driveMapping=useCallback((linear:number,angular:number)=>{
    if(setupFloor) hold(linear,angular,setupFloor);
  },[hold,setupFloor]);
  const driveDockCreep=useCallback((linear:number,angular:number)=>hold(linear,angular,undefined,true),[hold]);

  useEffect(()=>{void api<State>('state').then(value=>{setState(value);setSystemPower(value.systemPower===true);setLoggedIn(true);},()=>setLoggedIn(false));},[]);
  useEffect(()=>{
    if(!loggedIn) return;
    void run(async()=>setChatConfig(await api<ChatConfig>('chat/settings')));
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
        if(type==='objects')setObjects(data);
        if(type==='voice-state')setVoice(data);
        if(type==='voice-error')setNotice(data+' · Einstellungen → Audio → Sprachcheck',true);
        if(type==='mood'){
          setHeardMood(data);
          if(['happy','playful','relieve','greeting'].includes(data))setHeart(n=>n+1);
        }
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

  if(loggedIn===null) return <main className="login-page"><p role="status">Connecting…</p></main>;
  if(!loggedIn) return <main className="login-page">
    <section className="login" aria-labelledby="login-title">
      <img className="login-mascot" src={mascot} alt=""/>
      <h1 id="login-title">Robot dashboard</h1>
      <form onSubmit={event=>{event.preventDefault();void run(async()=>{
        await api('login',{password});setPassword('');setLoggedIn(true);
      });}}>
        <label>Password
          <input type="password" autoComplete="current-password" value={password} onChange={event=>setPassword(event.target.value)} required/>
        </label>
        <button type="submit">Connect</button>
      </form>
      {notice.text&&<p role="alert">{notice.text}</p>}
    </section>
  </main>;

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
  const feedbackAt=voice?.trainedWake?.feedbackAt;
  const falseAlarm=feedbackAt&&<button type="button" className="false-alarm" disabled={!connected}
    title="Klangmerkmale lokal als Gegenbeispiel speichern"
    onClick={()=>void run(async()=>{
      setVoice(await api<VoiceSettings>('voice/trained/false-alarm',{at:feedbackAt}));
      setNotice('Fehlalarm als Gegenbeispiel gespeichert.');
    })}>Fehlalarm melden · {new Date(feedbackAt).toLocaleTimeString()}</button>;
  const stopTrip=voice?.pet?.tripActive&&<button type="button" className="danger"
    onClick={()=>void run(()=>api('stop',{}))}>Fahrt stoppen</button>;
  function easyChat(){
    const reply=chat.findLast(message=>'role' in message&&message.role==='Explorer');
    const user=chat.findLast(message=>'role' in message&&(message.role==='Voice'||message.role==='You'));
    const output=notice.error&&chat.length?notice.text:chatThinking?'Ich denke nach …':reply&&'text' in reply?reply.text:'';
    const phase=connected?voice?.phase:undefined;
    const hearing=phase==='wake'||phase==='capturing'||phase==='transcribing'||phase==='follow';
    const listeningText=phase==='wake'
      ?voice?.lastEvent?.word?`„${voice.lastEvent.word}“ erkannt`:'Wakeword erkannt'
      :phase==='follow'?'Erzähl weiter …':phase==='capturing'?'Ich höre zu …':'Ich schreibe mit …';
    const input=hearing?listeningText:user&&'text' in user?user.text:'';
    return <div className="easy-chat">
      {stopTrip&&<div role="status">{voice?.pet?.tripStatus} {stopTrip}</div>}
      {(voice?.phase==='capturing'||voice?.lastEvent?.type==='empty')&&falseAlarm}
      {(input||output)&&<div className="easy-conversation" aria-label="Letzter Dialog">
        {input&&<div className="easy-user-line">
          <div className="easy-bubble user" data-listening={hearing}>
            {hearing&&<span className="easy-listening-dot" aria-hidden="true"/>}
            <EasyReply key={input} label={hearing?'Spracherkennung':'Du'} text={input}/>
          </div>
        </div>}
        {output&&<div className="easy-bubble robot"><EasyReply key={output} label={robotName} text={output}/></div>}
      </div>}
      <form onSubmit={event=>{event.preventDefault();sendChat()}}>
        {voice?.pet&&<button type="button" className="pet-heart" aria-label={`${robotName} streicheln`} title="Streicheln"
          disabled={!connected||chatThinking||hearing||!!mediaActivity||voice.pet.searching}
          onClick={()=>void run(()=>api('voice/pet/play',{action:'cuddle'}))}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M12 21C9 18 2 14 2 8a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 6-7 10-10 13Z"/>
          </svg>
          {heart>0&&<span key={heart} aria-hidden="true" onAnimationEnd={()=>setHeart(n=>n===heart?0:n)}>♥</span>}
        </button>}
        <input aria-label={`Nachricht an ${robotName}`} placeholder={`Frag ${robotName} …`} value={prompt} onChange={event=>setPrompt(event.target.value)} maxLength={4000}/>
        {!!chat.length&&<button type="button" className="clear-chat" aria-label="Chat leeren" title="Chat aus der Ansicht entfernen"
          disabled={chatThinking||hearing} onClick={()=>{setChat([]);setPrompt('');}}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>
          </svg>
        </button>}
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
         {view==='Cockpit'&&state?.simulated===false&&<LiveAudio
           disabled={!connected||energy?.mode==='deep'} report={message=>setNotice(message,true)}/>}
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
      {view==='Cockpit'&&notice.text&&<div role={notice.error?'alert':'status'} className={`toast${notice.error?' toast-error':''}`} style={{top:'calc(100% + 4px)'}}>
        <span>{notice.text}</span><button aria-label="Dismiss message" onClick={()=>setNotice('')}>×</button>
      </div>}
    </header>
    {view==='Cockpit'?<main className="easy"><Easy objects={objects} visionReady={!!voice?.pet?.visionReady} petTrip={!!voice?.pet?.tripActive} chat={easyChat()} joystick={<DriveJoystick send={steer}/>} key={state?.revision??'none'} state={state} connected={connected} api={api}
       status={status} sleeping={sleeping} scan={connected?scan:null} lidarStandby={lidarStandby} lidarIdle={lidarIdle}
         wakeDrive={()=>void changeEnergy('active',false)} theme={resolvedTheme} ready={ready} openDockLearning={name=>{
           setDockLearningName(name||'Ladestation');navigate('Map');
         }}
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
           canNavigate={state?.simulated?state.mode==='autonomous':hardwareDrive&&state?.mode==='remote'&&
             (state.driveReady===true||state.telemetry.charging===true)}/>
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
         dockLearningName={dockLearningName} clearDockLearningRequest={()=>setDockLearningName(null)}
          driveAuthorized={driveAuthorized} startDriving={driveMapping} stopDriving={release} canDrive={canDrive} driveRemote={hold} driveDockCreep={driveDockCreep}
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
             {connected&&state?.localization&&<p className="muted">
               {state.localization.mode==='uninitialized'?'Kartenposition unbekannt':
                 state.localization.mode==='recovering'?'Kartenposition wird korrigiert':
                 `Position: ${state.localization.mode==='fused'?'LiDAR + ':''}Encoder${state.localization.imuUsed?' + MPU':''}`}
               {' · '}{state.localization.lidarRangesAvailable?'Abstandsdaten verfügbar':'Keine aktuellen Abstandsdaten'}
             </p>}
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
       {view==='Settings'&&<SettingsPage connected={connected&&!voicePending}>
        <SettingsGroup title="Allgemein" description="Robotername, Darstellung und Backup">
          <SettingsForm key={robotName} save={async fields=>{
            const {name}=await api<{name:string}>('robot-name',{name:String(fields.get('name')).trim()});
            setState(old=>old&&{...old,robotName:name});
          }}>
            <label>Robotername <input name="name" required maxLength={32} defaultValue={robotName}/></label>
          </SettingsForm>
          <SettingsForm key={theme} save={async fields=>setTheme(fields.get('theme') as Theme)}>
            <label>Farbschema <select name="theme" defaultValue={theme}>
              <option value="system">System</option><option value="light">Hell</option><option value="dark">Dunkel</option>
            </select></label>
          </SettingsForm>
          <BackupSettings connected={connected}/>
        </SettingsGroup>
        <SettingsGroup title="Akku und Laden" description="Ladungserkennung, Akkukapazität und Ladestation">
        {state?.simulated===false&&<SettingsForm key={state.telemetry.capacityAh??'unknown'} save={async fields=>{
          const value=String(fields.get('capacityAh')).trim();
          const capacityAh=value?Number(value):null;
          await api('battery-capacity',{capacityAh});
          setState(old=>old&&{...old,telemetry:{...old.telemetry,capacityAh}});
        }}>
          <label>Akkukapazität (Ah) <input name="capacityAh" type="number" min=".1" max="100" step="any"
            placeholder="Unbekannt" defaultValue={state.telemetry.capacityAh??''}/></label>
        </SettingsForm>}
        {state?.chargingSettings&&<div className="energy-settings"><h3>Ladungserkennung</h3>
          <p>Der Roboter meldet „Lädt“, wenn während der gesamten Bestätigungsdauer Strom in den Akku fließt.</p>
          <SettingsForm key={JSON.stringify(state.chargingSettings)} save={async fields=>{
              await api('charging/settings',{
                detectUnderLoad:fields.has('detectUnderLoad'),
                confirmSeconds:Number(fields.get('confirmSeconds')),
                relieveSound:fields.has('relieveSound')
              });
           }}>
            <div className="settings-cards">
             <fieldset><legend>Bestätigung</legend>
              <label>Bestätigungsdauer <input type="number" name="confirmSeconds" required min="1" max="8" step=".1" defaultValue={state.chargingSettings.confirmSeconds}/> s</label>
             </fieldset>
              <fieldset><legend>Letzte Andockstrecke</legend>
                <p>Der laufende LiDAR kann mehr Strom verbrauchen, als die Station liefert.</p>
                <label><input type="checkbox" name="detectUnderLoad" defaultChecked={state.chargingSettings.detectUnderLoad}/> LiDAR im Stand für die Kontaktprüfung pausieren</label>
             </fieldset>
            </div>
            <label><input type="checkbox" name="relieveSound" defaultChecked={state.chargingSettings.relieveSound}/> „Ahhh“ bei erkanntem Ladekontakt abspielen</label>
          </SettingsForm>
        </div>}
        {state?.dockingSettings&&<div className="energy-settings"><h3>Automatisch zur Ladestation</h3>
         <SettingsForm key={JSON.stringify(state.dockingSettings)} save={async fields=>{
             await api('docking/settings',{
               lowBatteryEnabled:fields.has('lowBatteryEnabled'),batteryPercent:Number(fields.get('batteryPercent')),
               idleEnabled:fields.has('idleEnabled'),idleMinutes:Number(fields.get('idleMinutes'))
             });
          }}>
           <div className="settings-cards">
           <fieldset><legend>Akkustand</legend>
             <label>Bei oder unter <input aria-label="Akkuschwelle in Prozent" type="number" name="batteryPercent" required min="1" max="100" defaultValue={state.dockingSettings.batteryPercent}/> %</label>
             <label><input type="checkbox" name="lowBatteryEnabled" defaultChecked={state.dockingSettings.lowBatteryEnabled}/> Bei niedrigem Akku automatisch laden</label>
           </fieldset>
           <fieldset><legend>Inaktivität</legend>
             <label>Nach <input aria-label="Inaktivität in Minuten" type="number" name="idleMinutes" required min="1" max="1440" defaultValue={state.dockingSettings.idleMinutes}/> Minuten</label>
             <label><input type="checkbox" name="idleEnabled" defaultChecked={state.dockingSettings.idleEnabled}/> Bei Inaktivität automatisch laden</label>
           </fieldset>
           </div>
         </SettingsForm>
       </div>}
       </SettingsGroup>
       {(state?.lidar||energy)&&<SettingsGroup title="Energiesparen und LiDAR" description="Sensorbetrieb und automatische Ruhemodi">
       {state?.lidar&&<div><h3>LiDAR</h3>
        <SettingsForm key={String(state.lidar.enabled)} save={async fields=>setState(await api<State>('lidar/power',{enabled:fields.has('enabled')}))}>
          <label><input type="checkbox" name="enabled" defaultChecked={state.lidar.enabled}/> LiDAR im aktiven Betrieb einschalten</label>
        </SettingsForm>
        <p role="status">{state.lidar.error??(state.lidar.ready?'Bereit':state.lidar.powered?'Warte auf Scans …':'Aus')}</p>
        <p>In beiden Standby-Modi ist der LiDAR aus. Beim Aufwecken startet er automatisch, wenn der Schalter aktiv ist. Ohne LiDAR ist die Fahrsteuerung gesperrt.</p>
      </div>}
       {energy&&<div className="energy-settings"><h3>Automatische Ruhemodi</h3>
         <p>Aktueller Modus: <strong>{energyLabels[selectedEnergy]}</strong> {energy.cpuMHz&&`· CPU bis ${energy.cpuMHz} MHz`}</p>
         {energy.hubError&&<p role="status">{energy.hubError}</p>}
         <p className="muted">Aktivierte Modi starten nach der eingestellten Inaktivität und sind auch oben im Energiemenü auswählbar. Deaktivierte Modi werden übersprungen.</p>
         <SettingsForm key={JSON.stringify(energy.settings)} save={async data=>{
           const settings:IdleSettings={
             enabled:true,standby:Number(data.get('standby')),deep:Number(data.get('deep')),
             autoStandby:data.has('autoStandby'),autoDeep:data.has('autoDeep'),
             lidarSeconds:state?.lidar?Number(data.get('lidarSeconds')):energy.settings.lidarSeconds,
             autoLidar:state?.lidar?data.has('autoLidar'):energy.settings.autoLidar
           };
           setState(await api<State>('energy/settings',settings));
          }}>
           <div className="settings-cards">
            {state?.lidar&&<fieldset>
             <legend>LiDAR aus</legend>
             <p className="muted">Nur der LiDAR schaltet ab. Kamera und Mikrofon bleiben aktiv.</p>
              <label>Nach <input type="number" required min="30" max="3600" name="lidarSeconds" defaultValue={energy.settings.lidarSeconds||60} aria-label="LiDAR aus nach Sekunden"/> Sekunden</label>
              <label><input type="checkbox" name="autoLidar" defaultChecked={energy.settings.enabled&&energy.settings.autoLidar&&energy.settings.lidarSeconds>0}/> LiDAR aus aktivieren</label>
           </fieldset>}
           <fieldset>
             <legend>Standby</legend>
             <p className="muted">{state?.lidar?'Kamera pausiert, LiDAR aus.':'Kamera pausiert.'} Das Mikrofon hört weiter auf das Weckwort.</p>
              <label>Nach <input type="number" required min="1" max="1439" name="standby" defaultValue={energy.settings.standby} aria-label="Standby nach Minuten"/> Minuten</label>
              <label><input type="checkbox" name="autoStandby" defaultChecked={energy.settings.enabled&&energy.settings.autoStandby}/> Standby aktivieren</label>
           </fieldset>
           <fieldset>
             <legend>Tiefstandby</legend>
             <p className="muted">Zusätzlich pausiert das Mikrofon. Aufwecken ist über das Dashboard möglich.</p>
              <label>Nach <input type="number" required min="1" max="1440" name="deep" defaultValue={energy.settings.deep} aria-label="Tiefstandby nach Minuten"/> Minuten</label>
              <label><input type="checkbox" name="autoDeep" defaultChecked={energy.settings.enabled&&energy.settings.autoDeep}/> Tiefstandby aktivieren</label>
            </fieldset>
           </div>
         </SettingsForm>
       </div>}
       </SettingsGroup>}
      {chatConfig&&<SettingsGroup title="ChatGPT" description="Modell und Reasoning-Stufe für den Roboterchat">
        <SettingsForm key={`${chatConfig.model}/${chatConfig.reasoning}`} save={async fields=>{
          const saved=await api<ChatConfig>('chat/settings',Object.fromEntries(fields));
          setChatConfig(saved);
          setModelInput('');
          void run(refreshVoice);
        }}>
          <label>Modellname
            <input name="model" defaultValue={chatConfig.model} list="chat-models" required maxLength={128}
              autoCapitalize="none" spellCheck={false} onChange={event=>{
                const id=event.target.value.trim();
                setModelInput(id);
                const levels=chatConfig.models.find(m=>m.id===id)?.levels;
                const select=event.target.form?.elements.namedItem('reasoning');
                if(levels?.length&&select instanceof HTMLSelectElement&&!levels.includes(select.value))
                  select.value=levels.includes(defaultChat.reasoning)?defaultChat.reasoning:levels[0];
              }}/>
          </label>
          <datalist id="chat-models">{chatConfig.models.map(({id})=><option key={id} value={id}/>)}</datalist>
          <label>Reasoning-Stufe
            <select name="reasoning" defaultValue={chatConfig.reasoning}>
              {reasoningLevels.map(level=><option key={level} value={level}
                disabled={modelLevels?.includes(level)===false}>{level}</option>)}
            </select>
          </label>
          <small className="muted">Standard: {defaultChat.model} · {defaultChat.reasoning}. Höhere Stufen können die Antwortzeit verlängern. Änderungen gelten ab der nächsten Anfrage.</small>
        </SettingsForm>
      </SettingsGroup>}
      <SettingsGroup title="Verhalten und Navigation" description="Antwortstil, Fahrverhalten und Akkuwarnung">
        <SettingsForm key={JSON.stringify(companion)} save={async fields=>setCompanion(await api<CompanionSettings>('companion',{
          personality:fields.get('personality'),greeting:fields.has('greeting'),
          motionDistanceCm:Number(fields.get('motionDistanceCm')),noProgressSeconds:Number(fields.get('noProgressSeconds')),
          lowBattery:Number(fields.get('lowBattery'))
        }))}>
          <label>Antwortstil <input name="personality" defaultValue={companion.personality} maxLength={500}/></label>
          <label><input type="checkbox" name="greeting" defaultChecked={companion.greeting}/> Begrüßung im Leerlauf (Simulator)</label>
          <label>Abstand zu Bewegung (cm) <input name="motionDistanceCm" type="number" required min={30} max={120} defaultValue={companion.motionDistanceCm}/></label>
           <small className="muted">30–120 cm ab LiDAR · Standard 40 cm. Der Kollisionsschutz bleibt aktiv.</small>
           <label>Wartezeit ohne Fahrfortschritt (Sek.) <input name="noProgressSeconds" type="number" required min={5} max={120}
             defaultValue={companion.noProgressSeconds}/></label>
           <small className="muted">Standard 22 Sekunden. Danach stoppt die Navigation und fragt, falls verfügbar, den Agenten.</small>
          <label>Akkuwarnung (%) <input name="lowBattery" type="number" required min={5} max={40} defaultValue={companion.lowBattery}/></label>
        </SettingsForm>
      </SettingsGroup>
      <SettingsGroup title="Audio" description="Sprachcheck, Stimme, Gespräche und Weckwörter">
        {falseAlarm}
        {voice?.pet&&!state?.simulated&&<VoiceCheck voice={voice} connected={connected} activity={mediaActivity}
          volume={speakerVolume} testSpeaker={cue=>api('voice/speaker-test',{cue})}/>}
        {voice?.pet&&<>
        <SettingsForm save={async (fields,form)=>{
          const routerKey=String(fields.get('routerKey')??'').trim();
          setVoice(await api<VoiceSettings>('voice/pet',{
            routerKey:fields.has('removeRouter')?null:routerKey||undefined,
            followPerson:fields.has('followPerson'),searchTrips:fields.has('searchTrips'),speechEnabled:fields.has('speechEnabled'),searchMinutes:Number(fields.get('searchMinutes')),
            voice:fields.get('voice'),router:fields.has('router'),model:fields.get('model'),follow:fields.has('follow'),
            followCloud:fields.has('followCloud'),
            onDock:fields.has('onDock'),idleMinutes:Number(fields.get('idleMinutes')),
            quietStart:Number(fields.get('quietStart')),quietEnd:Number(fields.get('quietEnd'))
          }));
          (form.elements.namedItem('routerKey') as HTMLInputElement).value='';
          const remove=form.elements.namedItem('removeRouter');
          if(remove instanceof HTMLInputElement)remove.checked=false;
        }}>
          <h3 className="audio-title">Stimme und Wiedergabe</h3>
          <label className="setting-row"><input type="checkbox" name="speechEnabled" defaultChecked={voice.pet.speechEnabled}/> Antworten vorlesen (Text-to-Speech)</label>
          <small className="muted">Ausgeschaltet antwortet der Roboter nur mit Lauten. Weckton, Mikrofon und Text im Chat bleiben erhalten. Die Hörprobe läuft nur im Browser.</small>
          <label className="setting-row">Stimme
            <select name="voice" defaultValue={voice.pet.voice}>
              {(['chirps','studio','fips','piper','nova','coral','eleven'] as const).map(id=><option key={id} value={id} disabled={!voice.pet!.voices.includes(id)}>
                {voiceNames[id]}{!voice.pet!.voices.includes(id)?' · nicht eingerichtet':''}
              </option>)}
            </select>
          </label>
          <button type="button" onClick={event=>{
            const form=event.currentTarget.form!;
            const player=form.querySelector('audio')!;
            const choice=new FormData(form).get('voice');
            void run(async()=>{
              const response=await fetch('/api/voice/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({voice:choice})});
              if(!response.ok)throw Error((await response.json()).error);
              if(player.src)URL.revokeObjectURL(player.src);
              player.src=URL.createObjectURL(await response.blob());
              player.hidden=false;
              await player.play();
            });
          }}>Hörprobe im Browser</button>
          <audio hidden controls style={{maxWidth:'100%'}}/>
          <small className="muted">KI-Stimme. Cloud-Stimmen senden den Antworttext an den Anbieter. Hörproben und Antworten können Kosten verursachen.</small>
          <h3 className="audio-title">Haustier</h3>
          <div className="actions">
            {([['cuddle','Kraulen'],['praise','Loben'],['seek','Such mich']] as const).map(([action,title])=>
              <button key={action} type="button" disabled={!connected||!!mediaActivity||voice.pet!.tripActive||voice.pet!.searching||action==='seek'&&!voice.pet!.canSearch}
                onClick={()=>void run(async()=>setVoice(await api<VoiceSettings>('voice/pet/play',{action})))}>{title}</button>)}
          </div>
          <small className="muted">Sag nach dem Weckton „Fein gemacht“, „Kuscheln“ oder „Spiel mit mir“. Antworte beim Spielen mit „Kuckuck“. „Gute Nacht“ pausiert spontane Reaktionen für acht Stunden oder bis zum nächsten direkten Sprachbefehl.</small>
          {voice.pet.canSearch?<><label>Nach Menschen schauen (Minuten, 0 = aus)
            <input name="searchMinutes" required type="number" min={0} max={180} defaultValue={voice.pet.searchMinutes}/></label>
            <small className="muted">Abseits der Station schaut Alfi im Leerlauf kurz nach vorne. Die Gesichtserkennung läuft lokal auf dem Pi und speichert keine Bilder.</small>
            <label><input type="checkbox" name="searchTrips" defaultChecked={voice.pet.searchTrips}/> Automatische Suchfahrten im Erdgeschoss</label>
            <small className="muted">Mit aktivem Intervall kann Alfi selbstständig ausdocken. Er bevorzugt Räume mit Präsenzmeldung, dann mit Licht. Ohne Hinweis wechselt er zwischen Wohnzimmer und Flur. Dort ruft er leise, schaut sich um und fährt nach der Suche oder Begrüßung zurück. Ruhezeit und manueller Tiefstandby pausieren die Automatik.</small>
            <label><input type="checkbox" name="followPerson" defaultChecked={voice.pet.followPerson}/> Nach der Begrüßung kurz folgen</label>
            <small className="muted">{voice.pet.visionReady?'Lokale Objekterkennung bereit. Bei einer eindeutig sichtbaren Person folgt Alfi höchstens 10 Sekunden oder einen Meter. Bei Sichtverlust endet die Begleitung. Du kannst auch „Folge mir“ sagen.':'Objektmodell fehlt. Alfi nutzt nur die Gesichtserkennung.'}</small>
            <small>Vor der ersten Fahrt die Ausfahrt prüfen und Alfi begleiten. Halte den Boden frei. Der LiDAR kann Kabel und niedrige Hindernisse übersehen.</small>
            <div className="actions">
              {stopTrip||<>
                <button type="button" disabled={!connected} onClick={()=>void run(async()=>setVoice(await api<VoiceSettings>('voice/pet/trip',{action:'check'})))}>Ausfahrt prüfen</button>
                <button type="button" disabled={!connected} onClick={()=>{
                  if(window.confirm('Ist der Fahrbereich frei und kannst du Alfi begleiten? Er fährt jetzt einmal los, wenn die Prüfung erfolgreich ist.'))
                    void run(async()=>setVoice(await api<VoiceSettings>('voice/pet/trip',{action:'start',areaClear:true})));
                }}>Suchfahrt starten</button>
              </>}
            </div>
            <small className="muted">„Ausfahrt prüfen“ testet die Strecke ohne Bewegung. „Suchfahrt starten“ gilt für eine einzelne Fahrt.</small>
            {voice.pet.tripStatus&&<p className="trip-status" role="status">{voice.pet.tripStatus}</p>}
            <small role="status">{voice.pet.searching?'Ich schaue nach …':voice.pet.lastLook?
              new Date(voice.pet.lastLook.at).toLocaleTimeString()+' · '+({found:'Jemand da!',empty:'Niemand im Blickfeld',error:'Kamera oder Erkennung nicht verfügbar'})[voice.pet.lastLook.result]:'Noch nicht nachgeschaut'}</small></>:
            <small className="muted">Für „Such mich“ werden die Kamera und die lokale Gesichtserkennung auf dem Pi benötigt.</small>}
          {voice.pet.canSearch&&<div className="pet-activity">
            <strong>Automatische Aktivitäten</strong>
            <p role="status">{voice.pet.deep&&!voice.pet.automaticDeep?'Manueller Tiefstandby · Suche und Mikrofon aus':voice.pet.resting?'Ruhezeit · spontane Reaktionen pausiert':
              voice.pet.tripActive?'Prüfung oder Suchfahrt läuft …':voice.pet.searching?'Suche läuft …':!voice.pet.searchDue?'Automatische Suche aus':
              voice.pet.searchDue<=Date.now()?'Nächste Suche im Leerlauf':'Nächste Suche frühestens um '+new Date(voice.pet.searchDue).toLocaleTimeString()}</p>
            <details><summary>Letzte Aktivitäten seit dem Start ({voice.pet.activity.length})</summary>
              {voice.pet.activity.map(({at,label},i)=><p key={at+'-'+i}>{new Date(at).toLocaleTimeString()} · {label}</p>)}
            </details>
          </div>}
          <h3 className="audio-title">Gespräche und Rückfragen</h3>
          <label><input type="checkbox" name="follow" defaultChecked={voice.pet.follow}/> Nach der Antwort 8 Sekunden weiter zuhören</label>
          <small className="muted">Bis zu drei Nachfragen ohne Weckwort. Gesprächstext wird protokolliert und kann ans Chatmodell gehen. Für Bewegungen und andere Aktionen ist das Weckwort erforderlich.</small>
          <label><input type="checkbox" name="followCloud" defaultChecked={voice.pet.followCloud}/> OpenAI auch für Rückfragen verwenden</label>
          <small className="muted">Sendet erkannte Rückfragen ohne erneutes Weckwort an OpenAI. Kosten möglich. {voice.transcriptionMode==='openai'&&voice.cloudAvailable?`Modell: ${voice.cloudModel}.`:'Erfordert OpenAI unter „Spracherkennung“.'}</small>
          <label><input type="checkbox" name="onDock" defaultChecked={voice.pet.onDock}/> Beim Laden auf das Weckwort hören</label>
          <small className="muted">Die geplante Suche und spontane Laute funktionieren am Dock auch bei schlafendem Mikrofon.</small>
          <details>
            <summary>OpenRouter · optional · {voice.pet.routerReady?voice.pet.router?'aktiv':'eingerichtet':'kein Schlüssel'}</summary>
            <p className="muted">Für Kurzantworten werden Text und bis zu fünf Gesprächsrunden an OpenRouter gesendet. Ohne OpenRouter antwortet der Pi-Chat. <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">Schlüssel erstellen</a></p>
            <label>OpenRouter-Schlüssel <input type="password" autoComplete="new-password" name="routerKey" maxLength={512}
              placeholder={voice.pet.routerReady?'Bereits hinterlegt':'sk-or-…'}/></label>
            <small className="muted">Nur im vertrauten Netzwerk eintragen. Der Schlüssel wird auf dem Pi gespeichert.</small>
            {voice.pet.routerSaved&&<label><input type="checkbox" name="removeRouter"/> Gespeicherten Schlüssel löschen</label>}
            <label>Modell <input name="model" required maxLength={120} defaultValue={voice.pet.model}/></label>
            <label><input type="checkbox" name="router" defaultChecked={voice.pet.router}/> OpenRouter für Kurzantworten aktivieren</label>
          </details>
          <h3 className="audio-title">Persönlichkeit und Nachtruhe</h3>
          <label>Spontane Laute alle (Minuten, 0 = aus) <input name="idleMinutes" required type="number" min={0} max={180} defaultValue={voice.pet.idleMinutes}/></label>
          <label>Nachtruhe ab (Uhr) <input name="quietStart" required type="number" min={0} max={23} defaultValue={voice.pet.quietStart}/></label>
          <label>Bis (Uhr) <input name="quietEnd" required type="number" min={0} max={23} defaultValue={voice.pet.quietEnd}/></label>
        </SettingsForm>
        {voice.pet.person?<p>Anrede: {voice.pet.person} <button type="button" onClick={()=>void run(async()=>{
          setVoice(await api<VoiceSettings>('voice/forget-name',{}));
        })}>Anrede löschen</button></p>:<p className="muted">Mit „Nenn mich …“ merkt sich dein Roboter deine Anrede.</p>}
        </>}
        <h3 className="audio-title">Spracherkennung</h3>
        {voice?.available&&<SettingsForm key={voice.language} save={async fields=>{
          setVoice(await api<VoiceSettings>('voice/language',{language:fields.get('language')}));
          setWake('');
          setWakeFeedback(null);
        }}>
        <label className="setting-row"><span>Lokales Sprachmodell</span>
          <select name="language" defaultValue={voice.language}>
            <option value="en" disabled={!voice?.languages.includes('en')}>English</option>
            <option value="de" disabled={!voice?.languages.includes('de')}>{voice?.languages.includes('de')?'Deutsch':'Deutsch (not installed)'}</option>
          </select>
        </label>
        </SettingsForm>}
        {voice?.available&&<SettingsForm key={voice.transcriptionMode} save={async fields=>{
          setVoice(await api<VoiceSettings>('voice/transcription',{mode:fields.get('mode')}));
        }}>
        <label className="setting-row"><span>Transkription nach dem Weckwort</span>
          <select name="mode" defaultValue={voice.transcriptionMode} aria-describedby="transcription-help">
            <option value="local">Local · Vosk</option>
            <option value="openai" disabled={!voice?.cloudAvailable}>OpenAI · with local fallback</option>
          </select>
        </label>
        </SettingsForm>}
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
        {voice&&<SettingsForm className="openai-settings" key={`${voice.cloudModel}/${voice.cloudLanguage}/${voice.cloudKeySource}`} save={async (fields,form)=>{
          const remove=fields.has('removeKey');
          const apiKey=String(fields.get('apiKey')??'').trim();
              setVoice(await api<VoiceSettings>('voice/openai',{
                model:fields.get('model'),language:fields.get('language'),apiKey:remove?null:apiKey||undefined
              }));
              const keyInput=form.elements.namedItem('apiKey');
              if(keyInput instanceof HTMLInputElement) keyInput.value='';
              const removeInput=form.elements.namedItem('removeKey');
              if(removeInput instanceof HTMLInputElement)removeInput.checked=false;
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
          <fieldset>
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
            {voice.cloudKeySource==='dashboard'&&<label className="settings-check"><input type="checkbox" name="removeKey"/> Gespeicherten API-Schlüssel entfernen</label>}
          </fieldset>
        </SettingsForm>}
        <h3 className="audio-title">Mikrofon und Weckwörter</h3>
        {voice?.available&&<SettingsForm key={String(voice.enabled)} save={async fields=>{
          setVoice(await api<VoiceSettings>('voice/listening',{enabled:fields.has('enabled')}));
        }}>
          <label className="setting-row"><span>Auf Weckwörter hören</span>
            <input type="checkbox" name="enabled" defaultChecked={voice.enabled}/>
          </label>
        </SettingsForm>}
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
          key={`${voice.trainedWake.name}/${voice.trainedWake.threshold}/${voice.trainedWake.enabled}`}
          disabled={!voice.available||state?.simulated===true||voicePending||!!mediaActivity}
          save={async settings=>setVoice(await api<VoiceSettings>('voice/trained/settings',settings))}/>}
        {wakeFeedback&&<p id="wake-word-feedback" role={wakeFeedback.error?'alert':'status'}
          className={wakeFeedback.error?'wake-error':'muted'}>{wakeFeedback.text}</p>}
        <p className="muted">Recognized speech, Pi replies and actions are recorded in <button className="text-button" onClick={()=>navigate('Logs')}>Logs</button>.</p>
      </SettingsGroup>
      <SettingsGroup title="Automatisierung" description="Zeitgesteuerte Aufgaben">
        <CronSettings api={api}/>
      </SettingsGroup>
      <SettingsGroup title="Skills" description="Installierte Skills verwalten und neue hinzufügen">
        <SkillSettings api={api}/>
      </SettingsGroup>
      </SettingsPage>}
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
