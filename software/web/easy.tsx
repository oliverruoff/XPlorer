import {lazy,Suspense,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type {Robot} from '../server/robot.ts';
import type {Pose,Revision} from '../server/schema.ts';
import {MapCanvas,type MapPoint} from './map-canvas.tsx';
import {TripCard} from './trip-card.tsx';
import './easy.css';
import {useRobotName} from './robot-name.ts';
import {DeletePosition} from './position-delete.tsx';
const Map3D=lazy(()=>import('./map-3d.tsx'));
type Goal=MapPoint&{name?:string;saved?:boolean};

export function EasyReply({text}:{text:string}){
  const viewport=useRef<HTMLDivElement>(null);
  const content=useRef<HTMLSpanElement>(null);
  const [duration,setDuration]=useState(0);
  useEffect(()=>{
    const box=viewport.current!,line=content.current!;
    const resize=new ResizeObserver(()=>{
      const width=line.getBoundingClientRect().width;
      setDuration(width>box.clientWidth?(width+48)/95:0);
    });
    resize.observe(box);resize.observe(line);
    return ()=>resize.disconnect();
  },[]);
  return <div className="easy-reply" role="status" tabIndex={0} title={text} ref={viewport}>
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
    const {resolution,origin,width,height,cells}=map.grid;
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
    const left=Math.round(((x.min+x.max)/2-origin.x)/resolution-w/2);
    const bottom=Math.round(((y.min+y.max)/2-origin.y)/resolution-h/2);
    return {...map.grid,width:w,height:h,origin:{...origin,x:origin.x+left*resolution,y:origin.y+bottom*resolution},
      cells:Array.from({length:w*h},(_,i)=>{
        const col=left+i%w,row=bottom+Math.floor(i/w);
        return col>=0&&col<width&&row>=0&&row<height?cells[row*width+col]:-1;
      })};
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
export function Easy({chat,state,api,connected,menu,headerTools,theme,ready,controls,canDrive}:{chat:ReactNode;state:ReturnType<Robot['state']>|null;api:<T>(path:string,body?:unknown)=>Promise<T>;connected:boolean;menu:ReactNode;headerTools:ReactNode;theme:'light'|'dark';ready:boolean;controls:ReactNode;canDrive:boolean}){
  const robotName=useRobotName();
  const [map,setMap]=useState<Revision|null>(null);
  const [cameraMain,setCameraMain]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const [error,setError]=useState('');
  const [pending,setPending]=useState(false);
  const [camera,setCamera]=useState('');
  const saveDialog=useRef<HTMLDialogElement>(null);
  const targetDialog=useRef<HTMLDialogElement>(null);
  const [name,setName]=useState('');
  const [saveError,setSaveError]=useState('');
  const [goal,setGoal]=useState<Goal|null>(null);
  const [preview,setPreview]=useState<Pose[]|null>(null);
  const [previewError,setPreviewError]=useState('');
  const revision=state?.revision;
  useEffect(()=>{
    if(!goal)return;
    let active=true;
    api<{points:Pose[]}>('map/navigation-preview',goal.saved?{revision,name:goal.name}:{revision,x:goal.x,y:goal.y}).then(result=>{
      if(active)setPreview(result.points);
    }).catch(reason=>{if(active)setPreviewError(reason.message)});
    return ()=>{active=false;};
  },[goal,revision,api]);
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
  const positions=map?.annotations.filter(a=>a.kind==='pose')??[];
  const job=state?.job;
  const busy=job&&(job.status==='running'||job.status==='paused');
  const navigation=job&&['navigate-to','navigate-point','drive-distance'].includes(job.action)?job:null;
  const trip=busy?navigation:null;
  const pose=connected?state?.pose:null;
  const canSave=!!pose&&!!map&&map.id===revision&&!busy&&!pending&&!state?.lease&&state?.mode!=='setup';
  const enabled=canSave&&ready;
  function chooseTarget(point:Goal){
    setGoal(point);setPreview(null);setPreviewError('');
    targetDialog.current?.showModal();
  }
  async function savePosition(){
    if(!canSave||!name.trim())return;
    setPending(true);setSaveError('');
    try{
      await api('command/remember-position',{name:name.trim(),revision});
      saveDialog.current?.close();
    }catch(reason){setSaveError((reason as Error).message)}
    finally{setPending(false)}
  }
  async function send(path:string,body:unknown){
    setError('');setPending(true);
    try{await api(path,body)}catch{setError('Befehl nicht bestätigt. Bitte Status prüfen.')}finally{setPending(false)}
  }
  const status=!connected?'Offline':trip?trip.status==='paused'?'Pausiert':'Unterwegs':busy?'Beschäftigt':!revision?'Keine aktive Karte':!pose?'Position unbekannt':!ready?'Fahren nicht verfügbar':'Bereit';
  const mode=(state as {energy?:{mode:string}}|null)?.energy?.mode;
  const sleeping=mode==='standby'||mode==='deep';
  const statusLabel=sleeping?(mode==='deep'?'Tiefstandby':'Standby'):`${status} · ${state?.floor?.replace(/_v\d+$/i,'')??'–'}`;
  const previewEnd=preview?.at(-1);
  const previewOffset=goal?.saved&&previewEnd?Math.round(100*Math.hypot(previewEnd.x-goal.x,previewEnd.y-goal.y)):0;
  return <div className="easy"><div className="easy-shell">
    <div className="easy-head">{menu}<div className="easy-title"><strong title={robotName}>{robotName}</strong><div title={statusLabel}><i style={{background:connected?'#21b284':'#aaa'}}/>{statusLabel}</div></div>
      {headerTools}</div>
    {error&&<div role="alert">{error}</div>}
    <div className="easy-stage">
      <div className={'easy-camera'+(cameraMain?'':' mini')}>
        {!sleeping&&camera!=='failed'&&connected&&<img alt="Livebild" src="/api/camera" onLoad={()=>setCamera('live')} onError={()=>setCamera('failed')}/>}
        {(sleeping||camera!=='live')&&<span>{sleeping?'Kamera pausiert':!connected||camera==='failed'?'Kamera offline':'Verbinde …'}</span>}
      </div>
      <div className={'easy-map'+(cameraMain?' mini':'')}>{map?<Suspense fallback={null}><Map3D compact light={theme==='light'} overview map={map} pose={pose??null}
        onDestination={enabled&&!cameraMain?chooseTarget:undefined}
        route={preview??(trip?.route?.revision===revision?trip?.route?.points:undefined)}/></Suspense>:status}</div>
      <button className="easy-swap" aria-label={cameraMain?'Karte vergrößern':'Kamera vergrößern'} onClick={()=>setCameraMain(value=>!value)}/>
    </div>
       {navigation&&<TripCard key={navigation.id} job={navigation}
        pose={pose??null} simulated={!!state?.simulated} connected={connected} pending={pending}
        control={action=>void send('navigation/control',{id:navigation.id,action})}/>}
      {!trip&&<button className="easy-save" disabled={!canSave} onClick={()=>{
        setName('');setSaveError('');saveDialog.current?.showModal();
      }}>＋ Aktuelle Position speichern</button>}
      <dialog className="easy-dialog" ref={saveDialog} aria-label="Position speichern">
        <form onSubmit={event=>{event.preventDefault();void savePosition()}}>
          <label>Wie soll die Position heißen?
            <input autoFocus required maxLength={80} value={name} onChange={event=>setName(event.target.value)}/>
          </label>
          {saveError&&<p role="alert">{saveError}</p>}
          <div><button type="button" onClick={()=>saveDialog.current?.close()}>Abbrechen</button>
            <button disabled={!canSave||!name.trim()}>Speichern</button></div>
        </form>
      </dialog>
      <dialog className="easy-dialog navigation-confirmation" ref={targetDialog} aria-label="Fahrt bestätigen" onClose={()=>{setGoal(null);setPreview(null)}}>
        <h2>{goal?.name?`Zu „${goal.name}“ fahren?`:'Hierhin navigieren?'}</h2>
        {preview&&goal&&map?<RoutePreview map={map} path={preview} goal={previewEnd??goal} theme={theme}/>:<p role="status">{previewError||'Route wird berechnet …'}</p>}
        {previewOffset>0&&<p>Sicherer Zielpunkt {previewOffset} cm neben der gespeicherten Position.</p>}
        <div><button autoFocus onClick={()=>targetDialog.current?.close()}>Abbrechen</button>
          <button disabled={!enabled||!preview||!goal} onClick={()=>{
            if(!goal)return;
            targetDialog.current?.close();
            if(goal.saved)void send('command/navigate-to',{revision,name:goal.name});
            else void send('command/navigate-point',{revision,x:goal.x,y:goal.y});
          }}>Losfahren</button></div>
      </dialog>
      {chat}
      <h2><button className="easy-toggle" aria-expanded={expanded} aria-controls="easy-controls" onClick={()=>setExpanded(!expanded)}>Steuerung</button></h2>
      <div id="easy-controls" hidden={!expanded}>
        {canDrive&&camera==='live'?<div className="overview-camera easy-drive">{controls}</div>:<p>Manuelle Steuerung benötigt Fernsteuerungsmodus, Fahrfreigabe und Livebild.</p>}
      </div>
      <h2>Raumnavigation</h2>
      <div className="easy-rooms">{rooms.map(room=><button key={room.name} disabled={!enabled} onClick={()=>chooseTarget({...room.arrival,name:room.name})}>{roomIcon(room.name)}{room.name}</button>)}</div>
      {map&&!rooms.length&&'Keine Räume hinterlegt.'}
      <h2>Gespeicherte Positionen</h2>
      <div className="easy-rooms">{map&&positions.map(position=><div className="easy-position" key={position.name}>
        <button disabled={!enabled} onClick={()=>chooseTarget({...position.pose,name:position.name,saved:true})}>
          {icon('drive')}{position.name}
        </button>
        <DeletePosition name={position.name} disabled={!connected||busy||pending||!!state?.lease||state?.mode==='setup'||map.id!==revision}
          onDelete={()=>void send('map/edit',{id:map.id,annotations:map.annotations.filter(entry=>entry!==position)})}/>
      </div>)}</div>
      {map&&!positions.length&&'Noch keine Positionen gespeichert.'}
  </div></div>
}
