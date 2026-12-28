import {lazy,Suspense,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {Box} from '../server/vision.ts';
import type {Robot} from '../server/robot.ts';
import type {Pose,Revision} from '../server/schema.ts';
import type {ScanSample} from '../server/hardware.ts';
import {LidarView} from './live-sensors.tsx';
import {RecoveryChat} from './recovery-chat.tsx';
import {cropMap,MapCanvas,type MapPoint} from './map-canvas.tsx';
import {DockApproachEditor} from './dock-approach-editor.tsx';
import {TripCard} from './trip-card.tsx';
import './easy.css';
import {DeletePosition} from './position-delete.tsx';
import {dockBearing} from '../docking.ts';
const Map3D=lazy(()=>import('./map-3d.tsx'));
type Goal=MapPoint&{name?:string;saved?:boolean};

export function EasyReply({text,label}:{text:string;label:string}){
  const viewport=useRef<HTMLDivElement>(null);
  const content=useRef<HTMLSpanElement>(null);
  const [duration,setDuration]=useState(0);
  useEffect(()=>{
    const box=viewport.current!,line=content.current!;
    const resize=new ResizeObserver(()=>{
      const width=line.getBoundingClientRect().width;
      setDuration(width>box.getBoundingClientRect().width+1?Math.max(4,(width+48)/55):0);
    });
    resize.observe(box);resize.observe(line);
    return ()=>resize.disconnect();
  },[]);
  return <div className="easy-reply" role="status" aria-label={label} tabIndex={0} title={text} ref={viewport}>
    <div key={text} className={duration?'easy-ticker':''} style={{animationDuration:`${duration}s`}}>
      <span ref={content}>{text}</span>
      {!!duration&&<span aria-hidden="true">{text}</span>}
    </div>
  </div>;
}

function RoutePreview({map,path,goal,theme}:{map:Revision;path:Pose[];goal:Goal;theme:string}){
  const viewport=useRef<HTMLElement>(null);
  const [aspect,setAspect]=useState(1);
  useEffect(()=>{
    const observer=new ResizeObserver(([{contentRect}])=>{
      if(contentRect.height&&contentRect.width)setAspect(contentRect.width/contentRect.height);
    });
    observer.observe(viewport.current!);
    return ()=>observer.disconnect();
  },[]);
  const grid=useMemo(()=>{
    const {resolution}=map.grid;
    // Include every bend, plus context beyond the endpoints even at the map edge.
    const extent=(axis:'x'|'y')=>{
      let min=goal[axis],max=min;
      for(const point of path){
        min=Math.min(min,point[axis]);
        max=Math.max(max,point[axis]);
      }
      return {min,max};
    };
    const x=extent('x'),y=extent('y');
    const span=Math.max(.6,x.max-x.min,(y.max-y.min)*aspect);
    const margin=Math.max(.25,span*.13);
    const h=Math.ceil(Math.max(y.max-y.min+2*margin,(x.max-x.min+2*margin)/aspect)/resolution)+1;
    const w=Math.ceil(h*aspect);
    return cropMap(map.grid,{x:(x.min+x.max)/2,y:(y.min+y.max)/2},w,h);
  },[map,path,goal,aspect]);
  const distance=path.reduce((sum,p,i)=>i?sum+Math.hypot(p.x-path[i-1].x,p.y-path[i-1].y):0,0);
  return <>
    <section ref={viewport} className="easy-route" aria-label="Geplante Route">
      <MapCanvas grid={grid} annotations={map.annotations} theme={theme} fit drivingRoute path={path} robot={path[0]} goal={goal}/>
    </section>
    <p>{distance.toLocaleString('de-DE',{maximumFractionDigits:2})} m · {goal.saved?'Mit gespeicherter Ausrichtung':'Rote Linie zum Ziel'}</p>
  </>;
}
const icons={home:'M3 10 12 3l9 7v11h-7v-7h-4v7H3Z',desk:'M3 4h18v12H3zM12 16v4m-5 0h10',food:'M4 3v6q3 4 6 0V3M7 3v18M19 21V3q-5 3-5 10h5',sofa:'M5 11V7q0-3 3-3h8q3 0 3 3v4M3 18v-6a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v6H3zm2 0v2m14-2v2',door:'M5 21V3h14v18M3 21h18m-6-9h1',camera:'M2 7h5l2-3h6l2 3h5v13H2zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',drive:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 11h18M12 11v10',water:'M12 3Q5 12 5 15a7 7 0 0 0 14 0Q19 12 12 3Z'};
function icon(key:keyof typeof icons){return <svg aria-hidden width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round"><path d={icons[key]}/></svg>}
function roomIcon(name:string){return icon(/büro|arbeit/i.test(name)?'desk':/küche|esszimmer/i.test(name)?'food':/wohn/i.test(name)?'sofa':/bad|toilette/i.test(name)?'water':/flur|kammer/i.test(name)?'door':'home')}
type StageView='map'|'camera'|'lidar';
type WakeState=ReturnType<Robot['state']>&{
  driveReady?:boolean;
  energy?:{mode:string;hubError?:string};
  lidar?:{enabled:boolean;error?:string};
};

export function Easy({objects,visionReady,petTrip,chat,joystick,state,api,connected,status,sleeping,scan,lidarStandby,lidarIdle,wakeDrive,theme,ready,controls,canDrive,openDockLearning}:{
  objects:Box[]|null;visionReady:boolean;petTrip:boolean;chat:ReactNode;joystick:ReactNode;
  state:(ReturnType<Robot['state']>&{robotName?:string;teachingMovement?:boolean;movementVersion?:number})|null;
  api:<T>(path:string,body?:unknown)=>Promise<T>;connected:boolean;status:string;sleeping:boolean;scan:ScanSample|null;
  lidarStandby:boolean;lidarIdle:boolean;wakeDrive:()=>void;theme:'light'|'dark';ready:boolean;
  controls:ReactNode;canDrive:boolean;openDockLearning:(name?:string)=>void
}){
  const [map,setMap]=useState<Revision|null>(null);
  const [stageView,setStageView]=useState<StageView>('map');
  const [expanded,setExpanded]=useState(false);
  const [showStick,setShowStick]=useState(false);
  const [error,setError]=useState('');
  const [pending,setPending]=useState(false);
  const [camera,setCamera]=useState('');
  const [movementName,setMovementName]=useState('');
  const [replaceMovement,setReplaceMovement]=useState(false);
  const [movementFeedback,setMovementFeedback]=useState('');
  const [movementPending,setMovementPending]=useState(false);
  const [movements,setMovements]=useState<{name:string;source:string}[]>([]);
  const [editingMovement,setEditingMovement]=useState<{name:string;newName:string}|null>(null);
  const saveDialog=useRef<HTMLDialogElement>(null);
  const targetDialog=useRef<HTMLDialogElement>(null);
  const [name,setName]=useState('');
  const [saveError,setSaveError]=useState('');
  const [savePose,setSavePose]=useState<Pose|null>(null);
  const [saveRevision,setSaveRevision]=useState<string|null>(null);
  const [isDock,setIsDock]=useState(false);
  const [dockHeading,setDockHeading]=useState<number|null>(null);
  const [goal,setGoal]=useState<Goal|null>(null);
  const [preview,setPreview]=useState<Pose[]|null>(null);
  const [previewError,setPreviewError]=useState('');
  const [waking,setWaking]=useState(false);
  const wakeRequest=useRef<AbortController|null>(null);
  const revision=state?.revision;
  const localized=!!state?.pose;
  const needsWake=sleeping||lidarIdle;
  const hardware=state?.simulated===false;
  const charging=state?.telemetry.charging===true;
  const docked=hardware&&(charging||!!state?.dockDeparture);
  useEffect(()=>{
    if(!goal||!targetDialog.current?.open||docked||needsWake||waking||!ready||!localized)return;
    let active=true;
    let retry:ReturnType<typeof setTimeout>|undefined;
    const body=goal.saved?{revision,name:goal.name}:{revision,x:goal.x,y:goal.y};
    const check=async()=>{
      if(!active||!targetDialog.current?.open)return;
      try{
        const result=await api<{points:Pose[]}>('map/navigation-preview',body);
        if(active){setPreview(result.points);setPreviewError('');}
      }catch(reason){
        if(!active)return;
        const message=(reason as Error).message;
        setPreview(null);
        setPreviewError(message);
        if(message==='Kein erreichbarer Weg zum Ziel')retry=setTimeout(()=>void check(),3000);
      }
    };
    void check();
    return ()=>{active=false;clearTimeout(retry);};
  },[goal,revision,api,docked,needsWake,waking,ready,localized]);
  useEffect(()=>()=>wakeRequest.current?.abort(),[]);
  useEffect(()=>{
    if(!connected)setCamera('');
    if(connected&&camera==='failed'){
      const retry=setTimeout(()=>setCamera(''),5000);
      return ()=>clearTimeout(retry);
    }
  },[connected,camera]);
  useEffect(()=>{
    if(!connected||!revision)return;
    let current=true;
    api<Revision>('revision/'+revision).then(value=>{if(current){setMap(value);setError('')}}).catch(()=>{if(current){setMap(null);setError('Karte nicht verfügbar.')}});
    return ()=>{current=false};
  },[api,revision,connected,state?.mapUpdates]);
  const rooms=map?.annotations.filter(a=>a.kind==='room')??[];
  const positions=map?.annotations.filter(a=>a.kind==='pose'||a.kind==='dock')??[];
  const job=state?.job;
  const busy=job&&(job.status==='running'||job.status==='paused');
  const navigation=job&&['navigate-to','navigate-point','drive-distance','dock','undock'].includes(job.action)?job:null;
  const trip=busy?navigation:null;
  const pose=connected?state?.pose:null;
  const lastKnownPose=map&&state?.lastKnownPose?.revision===map.id?state.lastKnownPose.pose:null;
  const available=connected&&!!map&&map.id===revision&&!busy&&!pending&&!waking&&!state?.lease&&state?.mode!=='setup';
  const canSave=!!pose&&available;
  const enabled=available&&(docked||needsWake?state?.mode==='remote':!!pose&&ready);
  const teaching=state?.teachingMovement===true;
  const canUndock=connected&&state?.mode==='remote'&&!busy&&!pending&&!waking&&!state.lease&&!teaching&&
    (state.telemetry.battery??0)>=17;
  const canSubmit=!!name.trim()&&revision===saveRevision&&canSave&&(!isDock||!!savePose&&dockHeading!==null);
  useEffect(()=>{
    if(!expanded||!connected||!hardware)return;
    let active=true;
    api<typeof movements>('command/list-movements',{}).then(items=>{if(active)setMovements(items);},
      (error:Error)=>{if(active)setMovementFeedback(error.message);});
    return ()=>{active=false;};
  },[api,expanded,connected,hardware,state?.movementVersion]);
  async function movementCommand(tool:string,body:unknown){
    setMovementPending(true);
    setMovementFeedback('');
    try{
      await api('command/'+tool,body);
      setEditingMovement(null);
    }catch(error){setMovementFeedback((error as Error).message);}
    finally{setMovementPending(false);}
  }
  async function teach(action:'start'|'save'|'cancel'){
    setMovementPending(true);
    setMovementFeedback('');
    try{
      await api('command/teach-movement',{action,...(action==='save'?{name:movementName.trim(),replace:replaceMovement}:{})});
      if(action==='save'){
        setMovementFeedback(`„${movementName.trim()}“ gespeichert.`);
        setMovementName('');
      }
      if(action!=='start')setReplaceMovement(false);
    }catch(error){setMovementFeedback((error as Error).message);}
    finally{setMovementPending(false);}
  }
  function chooseTarget(point:Goal){
    setGoal(point);setPreview(null);setPreviewError('');
    targetDialog.current?.showModal();
  }
  async function savePosition(){
    if(!canSubmit)return;
    setPending(true);setSaveError('');
    try{
      await api('command/remember-position',{name:name.trim(),revision,
        ...(isDock&&savePose&&dockHeading!==null?{dock:{...savePose,heading:dockHeading}}:{})});
      saveDialog.current?.close();
    }catch(reason){setSaveError((reason as Error).message)}
    finally{setPending(false)}
  }
  function aimDock(tail:MapPoint){
    if(!savePose)return;
    const heading=dockBearing(savePose,tail);
    if(heading!==undefined){setDockHeading(heading);setSaveError('');}
  }
  async function send(path:string,body:unknown){
    setError('');setPending(true);
    try{await api(path,body)}catch(reason){setError((reason as Error).message||'Befehl nicht bestätigt. Bitte Status prüfen.')}finally{setPending(false)}
  }
  async function startNavigation(waitForRoute=false){
    if(!goal||!revision||!enabled||wakeRequest.current||(!waitForRoute&&!docked&&!needsWake&&!preview))return;
    const body=goal.saved?{revision,name:goal.name}:{revision,x:goal.x,y:goal.y};
    const path=goal.saved?'command/navigate-to':'command/navigate-point';
    if(waitForRoute||docked){
      setPending(true);
      try{
        await api(path,{...body,...(waitForRoute?{waitForRoute:true}:{})});
        targetDialog.current?.close();
      }catch(reason){
        setPreviewError((reason as Error).message);
      }finally{
        setPending(false);
      }
      return;
    }
    if(needsWake){
      const request=new AbortController();
      wakeRequest.current=request;
      setWaking(true);setPreviewError('');
      try{
        let current=await api<WakeState>('energy',{mode:'active'});
        const deadline=performance.now()+75_000;
        while(!request.signal.aborted){
          if(current.revision!==revision||current.mode!=='remote'||current.lease||
            current.job?.status==='running'||current.job?.status==='paused')
            throw Error('Karte oder Fahrstatus hat sich geändert. Bitte wähle das Ziel erneut.');
          if(current.energy?.mode!=='active')throw Error('Der Roboter ist wieder im Standby.');
          if(current.lidar?.enabled===false)throw Error('LiDAR ist in den Einstellungen ausgeschaltet.');
          const fault=current.energy.hubError??current.lidar?.error;
          if(fault)throw Error(fault);
          if(current.driveReady&&current.pose)break;
          if(performance.now()>=deadline)throw Error(current.pose?'Fahrfreigabe nach dem Aufwecken nicht verfügbar.':'Der Roboter konnte sich nach dem Aufwecken nicht lokalisieren.');
          await new Promise(resolve=>setTimeout(resolve,500));
          if(!request.signal.aborted)current=await api<WakeState>('state');
        }
        if(request.signal.aborted)return;
        await api('map/navigation-preview',body);
        if(request.signal.aborted)return;
      }catch(reason){
        if(!request.signal.aborted)setPreviewError((reason as Error).message);
        return;
      }finally{
        if(wakeRequest.current===request){
          wakeRequest.current=null;
          setWaking(false);
        }
      }
    }
    targetDialog.current?.close();
    void send(path,body);
  }
  const previewEnd=preview?.at(-1);
  const previewOffset=goal?.saved&&previewEnd?Math.round(100*Math.hypot(previewEnd.x-goal.x,previewEnd.y-goal.y)):0;
  const enlarge=(view:StageView,label:string)=>stageView!==view&&
    <button type="button" className="easy-swap" aria-label={`${label} vergrößern`} onClick={()=>setStageView(view)}/>;
  return <>
    <div className="easy-dock-status" data-docked={connected&&charging}>
      <div className="easy-dock-status-inner">
        <span role="status" aria-hidden={!connected||!charging}>{state?.robotName??'XPlorer'} angedockt</span>
        {connected&&hardware&&charging&&<button type="button" className="easy-save easy-undock" disabled={!canUndock}
          title="40 cm gerade zurückfahren und um 180° drehen"
          onClick={()=>void send('docking/undock',{areaClear:true})}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M13 5h6v14h-6M15 12H4m4-4-4 4 4 4"/>
          </svg>
          Ausdocken
        </button>}
      </div>
    </div>
    {error&&<div role="alert">{error}</div>}
    <div className="easy-stage">
      <div className={'easy-panel easy-camera'+(stageView==='camera'?'':' mini mini-right')}>
        {!sleeping&&camera!=='failed'&&connected&&<img alt="Livebild" src="/api/camera" onLoad={()=>setCamera('live')} onError={()=>setCamera('failed')}/>}
        {(sleeping||camera!=='live')&&<span>{sleeping?'Kamera pausiert':!connected||camera==='failed'?'Kamera offline':'Verbinde …'}</span>}
        {objects&&camera==='live'&&!sleeping&&<svg className="easy-boxes" viewBox="0 0 640 480" aria-label="Lokal erkannte Objekte">
          {objects.map(({x,y,w,h,label,score},i)=><g key={i} transform={`translate(${(x-w/2)*640} ${(y-h/2)*480})`}>
            <rect width={w*640} height={h*480} fill="none" stroke="#57ffca" strokeWidth="3"/>
            <text x="4" y="21" fill="white" stroke="#123" strokeWidth="4" paintOrder="stroke" fontSize="18">{label==='person'?'Person':label} {Math.round(score*100)}%</text>
          </g>)}
        </svg>}
        {stageView==='camera'&&visionReady&&connected&&!sleeping&&camera==='live'&&!petTrip&&<div className="easy-vision">
          <button type="button" disabled={pending} onClick={()=>void send('command/detect-objects',{seconds:15})}>
            {objects?'Erkannt · '+objects.length:pending?'Bitte warten …':'Objekte · 15 s'}</button>
          {!docked&&<button type="button" disabled={pending||!canDrive} onClick={()=>{
            if(window.confirm('Alfi folgt einer einzelnen Person bis zu 10 Sekunden. Ist der Boden frei?'))void send('command/follow-person',{});
          }}>Folge mir</button>}
        </div>}
        {enlarge('camera','Kamera')}
      </div>
      <div className={'easy-panel easy-map'+(stageView==='map'?'':stageView==='camera'?' mini mini-right':' mini mini-left')}>
        {map?<Suspense fallback={null}><Map3D compact robotView light={theme==='light'} overview map={map} pose={pose??null} lastKnownPose={lastKnownPose}
          onDestination={enabled&&stageView==='map'?chooseTarget:undefined}
          route={preview??(trip?.route?.revision===revision?trip?.route?.points:undefined)}/></Suspense>:status}
        {enlarge('map','Karte')}
      </div>
      <div className={'easy-panel easy-lidar'+(stageView==='lidar'?'':' mini mini-left')}>
        {lidarStandby?<span>LiDAR in Standby</span>:scan?<LidarView scan={scan}/>:<span>LiDAR offline</span>}
        {enlarge('lidar','LiDAR')}
      </div>
    </div>
    <button type="button" className="easy-save stick-toggle" aria-expanded={showStick}
      onClick={()=>setShowStick(!showStick)}>{icon('drive')} Joystick</button>
    {showStick&&(docked?<p className="stick-panel">Bitte zuerst ausdocken.</p>:sleeping?
      <button className="easy-save" disabled={!connected} onClick={wakeDrive}>Fernsteuerung aktivieren</button>:
      canDrive&&camera==='live'?joystick:<p className="stick-panel">Joystick benötigt Fernsteuerungsmodus, Fahrfreigabe und Livebild.</p>)}
       {navigation&&<TripCard key={navigation.id} job={navigation}
         pose={pose??null} simulated={!!state?.simulated} connected={connected} pending={pending}
         control={action=>void send('navigation/control',{id:navigation.id,action})}/>}
       <RecoveryChat api={api} connected={connected}/>
       {hardware&&!charging&&!trip&&map?.id===revision&&positions.some(p=>p.kind==='dock'&&p.finalApproach)&&
         <details className="easy-manual-undock">
           <summary>Manuell ausdocken</summary>
           <p>Kein bestätigter Ladekontakt. Nur benutzen, wenn der Roboter tatsächlich in der Station steht und Rückweg und Wendeplatz frei sind.</p>
           {positions.map(p=>p.kind==='dock'&&p.finalApproach&&<button type="button" key={p.name} disabled={!canUndock}
             onClick={()=>{
               if(window.confirm(`Steht der Roboter in „${p.name}“? 40 cm Rückweg und Platz für eine halbe Drehung müssen frei sein. Die Ausfahrt erfolgt ohne LiDAR. Jetzt ausdocken?`))
                 void send('docking/undock',{confirmedStation:p.name,areaClear:true,odometryOnly:true});
             }}>Aus „{p.name}“ ausdocken</button>)}
         </details>}
       <dialog className="easy-dialog easy-save-dialog" ref={saveDialog} aria-label="Position speichern" onCancel={event=>{if(pending)event.preventDefault();}}>
        <form onSubmit={event=>{event.preventDefault();void savePosition()}}>
           <label>Wie soll die Position heißen?
            <input autoFocus required maxLength={80} value={name} disabled={pending} onChange={event=>setName(event.target.value)}/>
           </label>
           <label className="dock-checkbox">
              <input type="checkbox" checked={isDock} disabled={pending} onChange={event=>{
                if(hardware&&event.target.checked){
                  saveDialog.current?.close();
                  openDockLearning(name.trim());
                }else setIsDock(event.target.checked);
              }}/>
             <span>Als Ladestation speichern</span>
           </label>
            {!savePose?<p>Für die manuelle Position muss der Roboter lokalisiert sein. Aktiviere den LiDAR und öffne den Dialog erneut.</p>:
             isDock&&map&&<>
             <ol>
               <li>Der rote Punkt ist der feste Ladepunkt.</li>
               <li>Ziehe den weißen Griff auf die Anfahrseite. Der Pfeil bleibt 30 cm lang und zeigt zum Ladepunkt.</li>
               <li>Prüfe die Richtung und speichere.</li>
             </ol>
             <DockApproachEditor map={map} theme={theme} tip={{...savePose,heading:dockHeading??savePose.heading}} onAim={aimDock}/>
             <label>Anfahrtrichtung: {Math.round((dockHeading??savePose.heading)*180/Math.PI)}°
               <input type="range" min="-180" max="180" value={Math.round((dockHeading??savePose.heading)*180/Math.PI)}
                 onChange={event=>setDockHeading(Number(event.target.value)*Math.PI/180)}/>
             </label>
             {dockHeading===null&&<button type="button" onClick={()=>setDockHeading(savePose.heading)}>Aktuelle Roboterausrichtung übernehmen</button>}
           </>}
           {revision!==saveRevision&&<p role="alert">Die Karte hat sich geändert. Öffne den Dialog erneut.</p>}
           {saveError&&<p role="alert">{saveError}</p>}
          <div><button type="button" disabled={pending} onClick={()=>saveDialog.current?.close()}>Abbrechen</button>
              <button disabled={!canSubmit}>Speichern</button></div>
        </form>
      </dialog>
       <dialog className="easy-dialog navigation-confirmation" ref={targetDialog} aria-label="Fahrt bestätigen" onClose={()=>{
         wakeRequest.current?.abort();wakeRequest.current=null;setWaking(false);setGoal(null);setPreview(null);
       }}>
         <h2>{goal?.name?`Zu „${goal.name}“ fahren?`:'Hierhin navigieren?'}</h2>
          {docked?<p>Der Roboter dockt zuerst ab, lokalisiert sich mit LiDAR und plant dann die Route.</p>:
           waking?<p role="status">Der Roboter wacht auf. Warte auf Sensoren und Lokalisierung …</p>:
           needsWake?<p>{sleeping?'Der Roboter ist im Standby.':'Der LiDAR ist im Standby.'} Nach dem Aufwecken startet die Fahrt, sobald der Roboter lokalisiert und die Route frei ist.</p>:
           preview&&goal&&map?<RoutePreview map={map} path={preview} goal={previewEnd??goal} theme={theme}/>:
           !previewError&&<p role="status">{ready&&pose?'Route wird berechnet …':'Warte auf Fahrfreigabe und Lokalisierung …'}</p>}
         {previewError&&<p role="alert">{previewError}</p>}
          {!docked&&!needsWake&&!waking&&previewOffset>0&&<p>Sicherer Zielpunkt {previewOffset} cm neben der gespeicherten Position.</p>}
          <div><button autoFocus onClick={()=>targetDialog.current?.close()}>Abbrechen</button>
             {!docked&&previewError==='Kein erreichbarer Weg zum Ziel'&&
              <button disabled={!enabled||!goal} onClick={()=>void startNavigation(true)}>{hardware?'Fahrt versuchen':'Losfahren, sobald der Weg frei ist'}</button>}
             <button disabled={!enabled||(!docked&&!needsWake&&!preview)||!goal} onClick={()=>void startNavigation()}>
              {docked?'Abdocken und losfahren':needsWake?'Aufwecken und losfahren':'Losfahren'}
           </button></div>
      </dialog>
      {chat}
      <h2><button className="easy-toggle" aria-expanded={expanded} aria-controls="easy-controls" onClick={()=>setExpanded(!expanded)}>Steuerung</button></h2>
      <div id="easy-controls" hidden={!expanded}>
          {showStick?<button className="easy-save" onClick={()=>setShowStick(false)}>Zur Tastensteuerung wechseln</button>:
            canDrive&&camera==='live'?<div className="overview-camera easy-drive">{controls}</div>:sleeping?
            <button type="button" disabled={!connected} onClick={wakeDrive}>Fernsteuerung aktivieren</button>:
              <p>Manuelle Steuerung benötigt Fernsteuerungsmodus, Fahrfreigabe und Livebild.</p>}
          {hardware&&<div className="easy-teaching">
            {teaching?<form onSubmit={event=>{event.preventDefault();void teach('save');}}>
              <p role="status">Aufnahme läuft · Bewegung vorfahren (bis 5 Sekunden), dann die Fahrtasten loslassen und speichern.</p>
              <input aria-label="Name der Bewegung" placeholder="z. B. Nicken" value={movementName} maxLength={80}
                onChange={event=>setMovementName(event.target.value)} />
              <label><input type="checkbox" checked={replaceMovement}
                onChange={event=>setReplaceMovement(event.target.checked)}/> Vorhandene ersetzen</label>
              <button disabled={movementPending||!movementName.trim()||!connected}>Speichern</button>
              <button type="button" disabled={movementPending||!connected} onClick={()=>void teach('cancel')}>Abbrechen</button>
            </form>:<button type="button" disabled={movementPending||!canDrive||camera!=='live'}
              onClick={()=>void teach('start')}>Bewegung aufnehmen</button>}
            <h3>Bewegungen</h3>
            <ul className="easy-movements">{movements.map(({name,source})=><li key={name}>
              {editingMovement?.name===name?<form onSubmit={event=>{
                event.preventDefault();
                void movementCommand('edit-movement',{action:'rename',name,newName:editingMovement.newName.trim()});
              }}>
                <input aria-label="Neuer Name" value={editingMovement.newName} maxLength={80}
                  onChange={event=>setEditingMovement({...editingMovement,newName:event.target.value})}/>
                <button disabled={movementPending||!connected||!editingMovement.newName.trim()}>Speichern</button>
                <button type="button" onClick={()=>setEditingMovement(null)}>Abbrechen</button>
              </form>:<>
                <span>{name} <small>{source==='builtin'?'Standard':'Aufnahme'}</small></span>
                <button type="button" disabled={movementPending||teaching||!connected}
                  onClick={()=>void movementCommand('replay-movement',{name})} aria-label={`${name} abspielen`}>Abspielen</button>
                <button type="button" disabled={movementPending||teaching||!connected}
                  onClick={()=>setEditingMovement({name,newName:name})} aria-label={`${name} umbenennen`}>Umbenennen</button>
                <button type="button" disabled={movementPending||teaching||!connected}
                  onClick={()=>{if(window.confirm(`„${name}“ löschen?`))void movementCommand('edit-movement',{action:'delete',name});}}
                  aria-label={`${name} löschen`}>Löschen</button>
              </>}
            </li>)}</ul>
            {movementFeedback&&<p role="status">{movementFeedback}</p>}
          </div>}
      </div>
      <h2>Raumnavigation</h2>
      <div className="easy-rooms">{rooms.map(room=><button key={room.name} disabled={!enabled} onClick={()=>chooseTarget({...room.arrival,name:room.name})}>{roomIcon(room.name)}{room.name}</button>)}</div>
      {map&&!rooms.length&&'Keine Räume hinterlegt.'}
      <h2>Gespeicherte Positionen</h2>
      <div className="easy-rooms">{map&&positions.map(position=><div className="easy-position" key={position.name}>
        <button disabled={!enabled||position.kind==='dock'&&!position.finalApproach}
          onClick={()=>chooseTarget({...position.kind==='dock'?position.approach:position.pose,name:position.name,saved:true})}>
          {position.kind==='dock'?<span aria-label="Ladestation">⚡</span>:icon('drive')}{position.name}
        </button>
        <DeletePosition name={position.name} disabled={!connected||busy||pending||!!state?.lease||state?.mode==='setup'||map.id!==revision}
          onDelete={()=>void send('map/edit',{id:map.id,annotations:map.annotations.filter(entry=>entry!==position)})}/>
      </div>)}</div>
      {hardware&&map&&positions.map(position=>position.kind==='dock'&&position.corner&&charging&&!trip&&
        <button key={position.name} className="easy-save" disabled={!available} onClick={()=>{
          if(window.confirm(`„${position.name}“ testen? Der Roboter fährt 10 cm rückwärts und dockt selbstständig wieder an. Nur starten, wenn der Boden frei und eben ist und du die Fahrt beaufsichtigst.`))
            void send('docking/test',{name:position.name,revision,distance:.1,areaClear:true});
        }}>Andocken testen · {position.name} · 10 cm</button>)}
      {map&&!positions.length&&'Noch keine Positionen gespeichert.'}
      {!trip&&<div className="position-actions">
        <button className="easy-save" disabled={!canSave} onClick={()=>{
          setName('');setSaveError('');setIsDock(false);setDockHeading(null);
          setSavePose(pose??null);setSaveRevision(revision??null);saveDialog.current?.showModal();
        }}>＋ Aktuelle Position speichern</button>
        {hardware&&<button className="easy-save" onClick={()=>openDockLearning()}>⚡ Ladestation einlernen</button>}
      </div>}
  </>;
}
