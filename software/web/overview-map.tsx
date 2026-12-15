import {lazy,Suspense,useEffect,useRef,useState} from 'react';
const Map3D=lazy(()=>import('./map-3d.tsx'));
import type {Robot} from '../server/robot.ts';
import type {Pose,Revision} from '../server/schema.ts';
import type {MapPoint} from './map-canvas.tsx';
import {CarpetKey,useCarpets} from './learned-carpets.tsx';
import {LiveKey,useOverlay} from './live-overlay.tsx';
import {OverviewMapCanvas,type MapMode} from './overview-map-canvas.tsx';

type State=ReturnType<Robot['state']>;
type Floor={name:string;active:string|null};
type Destination=MapPoint&{revision:string};
type Route={revision:string;points:Pose[]};

export function OverviewMap({state,api,theme,connected,canNavigate,openMap}:{
  state:State|null;api:<T>(path:string,body?:unknown)=>Promise<T>;theme:string;connected:boolean;
  canNavigate:boolean;openMap:()=>void;
}) {
  const [floors,setFloors]=useState<Floor[]>([]);
  const [selected,setSelected]=useState('');
  const [map,setMap]=useState<Revision|null>(null);
  const [goal,setGoal]=useState<Destination|null>(null);
  const [preview,setPreview]=useState<Route|null>(null);
  const [previewError,setPreviewError]=useState('');
  const [error,setError]=useState('');
  const [pending,setPending]=useState(false);
  const [three,setThree]=useState(true);
  const [track,setTrack]=useState<{id:string;points:Pose[]}>({id:'',points:[]});
  const [expanded,setExpanded]=useState(false);
  const [mapMode,setMapMode]=useState<MapMode>('pan');
  const [dismissedJob,setDismissedJob]=useState<string|null>(null);
  const [lastPose,setLastPose]=useState<{revision:string;pose:Pose}|null>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const confirmation=useRef<HTMLDialogElement>(null);
  const active=floors.filter(floor=>floor.active);
  const floor=active.find(floor=>floor.name===selected)??active.find(floor=>floor.name===state?.floor)??active[0];
  const revision=floor?.name===state?.floor?state?.revision??floor?.active:floor?.active;
  const {display:visibleMap,areas}=useCarpets(map?.id===revision?map:null,api,connected);
  const pose=visibleMap&&state?.revision===visibleMap.id&&connected?state.pose:null;
  const overlay=useOverlay(api,pose?visibleMap?.id:undefined);
  const marker=pose??(lastPose?.revision===revision?lastPose?.pose:null);
  const job=state?.job;
  const navigation=job&&['navigate-to','navigate-point'].includes(job.action)?job:null;
  const paused=navigation?.status==='paused';
  const activeNavigation=navigation&&(navigation.status==='running'||paused)?navigation:null;
  const live=connected&&state?.revision===navigation?.route?.revision?state?.pose:null;
  useEffect(()=>{
    if(!navigation||!live||!activeNavigation)return;
    setTrack(old=>{
      if(old.id!==navigation.id)return {id:navigation.id,points:[live]};
      const last=old.points.at(-1);
      if(last&&Math.hypot(last.x-live.x,last.y-live.y)<.015)return old;
      return {id:old.id,points:[...old.points.slice(-499),live]};
    });
  },[navigation?.id,navigation?.status,live?.x,live?.y]);
  const shownRoute=goal?preview:activeNavigation||navigation?.status==='completed'?navigation?.route:null;
  useEffect(()=>{
    if(!connected) return;
    let current=true;
    api<Floor[]>('floors').then(rows=>{if(current) setFloors(rows);},reason=>{if(current) setError(reason.message);});
    return ()=>{current=false;};
  },[api,connected,state?.mapUpdates]);
  useEffect(()=>{
    if(!revision||!connected) return;
    let current=true;
    api<Revision>('revision/'+revision).then(value=>{if(current) setMap(value);},reason=>{if(current) setError(reason.message);});
    return ()=>{current=false;};
  },[api,revision,connected]);
  useEffect(()=>{
    if(state?.pose&&state.revision&&connected) setLastPose({revision:state.revision,pose:state.pose});
  },[state?.pose?.x,state?.pose?.y,state?.pose?.heading,state?.revision,connected]);

  async function send(path:string,body:unknown) {
    setPending(true);
    setError('');
    try {await api(path,body);}
    catch(reason) {setError(String(reason instanceof Error?reason.message:reason));}
    finally {setPending(false);}
  }

  async function chooseDestination(target:Destination) {
    setGoal(target);
    setPreview(null);
    setPreviewError('');
    confirmation.current?.showModal();
    try {setPreview(await api<Route>('map/navigation-preview',target));}
    catch(reason) {setPreviewError(String(reason instanceof Error?reason.message:reason));}
  }

  const content=()=> <>
    {active.length>1&&<select aria-label="Kartenetage" value={floor?.name??''} onChange={event=>setSelected(event.target.value)}>
      {active.map(row=><option key={row.name}>{row.name}</option>)}
    </select>}
    {visibleMap&&<div className="overview-map-actions"><CarpetKey count={areas.length}/><button onClick={()=>setThree(!three)}>{three?'2D · Ziel wählen':'3D-Ansicht'}</button></div>}
    {overlay&&<LiveKey/>}
    {visibleMap&&three?<Suspense fallback={<p>3D wird geladen …</p>}><Map3D overview overlay={overlay} light={theme==='light'} map={visibleMap} pose={pose}
      route={shownRoute?.revision===revision?shownRoute.points:undefined}
      trail={!goal&&navigation?.route?.revision===revision&&track.id===navigation?.id?track.points:undefined}/></Suspense>:visibleMap?<OverviewMapCanvas key={visibleMap.id} mode={mapMode} setMode={setMapMode}
        overlay={overlay} grid={visibleMap.grid} annotations={visibleMap.annotations} theme={theme} robot={marker} lastKnown={!pose}
        goal={goal?.revision===revision?goal:shownRoute?.revision===revision?shownRoute.points.at(-1):null}
        path={shownRoute?.revision===revision?shownRoute.points:null} drivingRoute
        onPoint={pose&&canNavigate&&!activeNavigation&&!pending?point=>{
          void chooseDestination({...point,revision:visibleMap.id});
        }:undefined}/>:<div className="overview-map-canvas"><p>{revision?'Karte wird geladen …':'Keine aktive Karte.'}</p></div>}
    <div className="overview-map-actions">
      {activeNavigation?<div className="overview-map-actions" role="group" aria-label="Navigationssteuerung">
        <button disabled={!connected||pending} onClick={()=>void send('navigation/control',{id:activeNavigation.id,action:paused?'resume':'pause'})}>
          <span aria-hidden="true">{paused?'▶':'⏸'}</span> {paused?'Fortsetzen':'Pausieren'}
        </button>
        <button disabled={!connected} onClick={()=>void send('navigation/control',{id:activeNavigation.id,action:'cancel'})}>
          <span aria-hidden="true">■</span> Abbrechen
        </button>
      </div>:<>
        <span>{pose&&three?'Ziehen zum Drehen · Scrollen zum Zoomen':pose?(canNavigate?(mapMode==='navigate'?'Auf die Karte klicken, um ein Ziel zu wählen.':'Mausrad zum Zoomen, Karte zum Verschieben ziehen.'):'Roboter lokalisiert.'):
          marker?'Letzte bekannte Position · Lokalisierung ausstehend':'Position nicht lokalisiert.'}</span>
        {visibleMap&&!pose&&connected&&<button disabled={pending||state?.mode==='setup'} onClick={()=>void send('command/relocalize',{floor:visibleMap.floor})}>Lokalisieren</button>}
      </>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {navigation&&dismissedJob!==navigation.id&&<div className="overview-navigation-status">
      <p role="status">Navigation: {paused?'pausiert':navigation.status}{navigation.detail&&` · ${navigation.detail}`}</p>
      {!activeNavigation&&<button type="button" className="navigation-dismiss" aria-label="Navigationsmeldung schließen"
        title="Meldung schließen" onClick={()=>setDismissedJob(navigation.id)}>×</button>}
    </div>}
  </>;

  return <section className="sensor-pane overview-map" aria-label="Karte und Navigation">
    <div className="card-title"><h2>Karte</h2><div>
      <button disabled={!visibleMap} onClick={()=>{dialog.current?.showModal();setExpanded(true);}}>Karte vergrößern</button>
      <button onClick={openMap}>Karte bearbeiten</button>
    </div></div>
    {content()}
    {state?.poiDeletions.map(request=><div key={request.id} className="overview-map-actions">
      <span>„{request.name}“ ({request.floor}) löschen?</span>
      <button disabled={pending||!connected} onClick={()=>void send('map/poi-deletion',{id:request.id,approve:true})}>Löschen bestätigen</button>
      <button disabled={pending||!connected} onClick={()=>void send('map/poi-deletion',{id:request.id,approve:false})}>Ablehnen</button>
    </div>)}
    <dialog ref={dialog} className="overview-map-dialog" aria-label="Vergrößerte Karte" onClose={()=>setExpanded(false)}>
      <div className="card-title"><h2>{visibleMap?.floor??'Karte'}</h2><button onClick={()=>dialog.current?.close()}>Schließen</button></div>
      {expanded&&content()}
    </dialog>
    <dialog ref={confirmation} className="navigation-confirmation" aria-label="Fahrt bestätigen" onClose={()=>setGoal(null)}>
      <h2>Hierhin navigieren?</h2>
      <p role="status">{previewError||(!preview?'Route wird berechnet …':'Die rote Linie zeigt die geplante Route.')}</p>
      <div className="overview-map-actions">
        <button autoFocus onClick={()=>confirmation.current?.close()}>Abbrechen</button>
        <button disabled={!preview||!goal||goal.revision!==revision||!connected||!pose||!canNavigate||Boolean(activeNavigation)||pending} onClick={()=>{
          if(!goal) return;
          confirmation.current?.close();
          void send('command/navigate-point',goal);
        }}>Losfahren</button>
        {state&&!state.simulated&&<button disabled={!preview||!goal||goal.revision!==revision||!connected||!pose||!canNavigate||Boolean(activeNavigation)||pending} onClick={()=>{
          if(!goal||!window.confirm('Experimentelle Testfahrt mit Kurven, kürzeren Stopps, Positionskorrektur und Anfahrhilfe. Nur vor Ort auf freier, ebener Fläche mit Abstand zu Treppen, Menschen und Tieren testen. Stopp griffbereit?'))return;
          confirmation.current?.close();
          void send('map/test-drive',goal);
        }}>Testfahrt (einmalig)</button>}
      </div>
    </dialog>
 </section>;
}
