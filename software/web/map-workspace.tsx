import {lazy,Suspense,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {useRobotName} from './robot-name.ts';
import {DeletePosition} from './position-delete.tsx';
const Map3D=lazy(()=>import('./map-3d.tsx'));
import {TextureRecording} from './texture-recording.tsx';
import {annotation,type Annotation,type Grid,type Pose,type Revision} from '../server/schema.ts';
import {inside} from '../server/planning.ts';
import {dockBearing} from '../docking.ts';
import {corridor} from '../server/corridor.ts';
import {carpetPlan} from '../server/carpet.ts';
import type {Robot} from '../server/robot.ts';
import {LiveKey,useOverlay} from './live-overlay.tsx';
import {MapCanvas,mapColors,type MapPoint} from './map-canvas.tsx';
import {DockApproachEditor} from './dock-approach-editor.tsx';
import {existingDock,type LearnedDock} from './dock-learning.tsx';
import {CarpetKey,useCarpets} from './learned-carpets.tsx';
import {DriveKeypad} from './drive-keypad.tsx';
import type {DriveSpeed} from '../drive-speed.ts';
import {paintGrid} from './grid-brush.ts';

type State=ReturnType<Robot['state']>&{textureSession?:string|null;texturePose?:Pose|null;mappingReady?:boolean;mappingChecks?:Record<MappingCheck,boolean>;rosRestarting?:boolean;lidar?:{enabled:boolean;ready:boolean;idle?:boolean}};
const mappingComponents={
  slam:{label:'SLAM',hint:'Prüfe, ob der ROS-Container mit dem Mapping-Launch und SLAM Toolbox läuft.'},
  lidar:{label:'LiDAR',hint:'Prüfe Stromversorgung und USB-Kabel des LiDAR. Für die Aufnahme braucht SLAM gefilterte Scans.'},
  encoders:{label:'Kalibrierte Radencoder',hint:'Prüfe die Encoderstecker am ESP32 und die Radkalibrierung in der ROS-Konfiguration (XPLORER_WHEEL_CALIBRATION).'},
  motor:{label:'Motorcontroller',hint:'Prüfe die Stromversorgung des Motorcontrollers und die USB-Verbindung zum ESP32.'},
} as const;
type MappingCheck=keyof typeof mappingComponents;
const mappingCheckNames=Object.keys(mappingComponents) as MappingCheck[];
type LibraryEntry={active:string|null;map:Revision};
type Editor={base:Revision;grid:Grid;entries:Annotation[];step:number;creating:boolean};
type Drawing={kind:Annotation['kind'];index:number|null;name:string;points:MapPoint[];boundary:boolean;arrival:MapPoint|null;angle:number;dockAngle?:number};
const steps=['LiDAR-Aufnahme','Räume','No-Go-Zonen & Teppiche','Interessante Orte','Übersicht'];
const kinds={carpet:'Teppich',room:'Raum','keep-out':'No-Go-Zone',poi:'Interessanter Ort',pose:'Gespeicherte Position',dock:'Ladestation'};
const stageKinds=['room','keep-out','poi'] as const;
const heading=(point:MapPoint)=>({...point,heading:0});
const isPolygon=(kind:Annotation['kind'])=>kind==='room'||kind==='keep-out'||kind==='carpet';

function editDrawing(kind:Annotation['kind'],index:number|null,entry?:Annotation):Drawing {
  const points=entry?.kind==='room'||entry?.kind==='keep-out'||entry?.kind==='carpet'?entry.vertices:
    entry?.kind==='poi'?[entry.center,{x:entry.center.x+entry.radius,y:entry.center.y}]:
    entry?.kind==='pose'?[entry.pose]:entry?.kind==='dock'?[entry.approach]:[];
  return {kind,index,name:entry?.name??'',points,boundary:false,arrival:entry?.kind==='room'?entry.arrival:null,
    angle:entry?.kind==='pose'?entry.pose.heading:0,dockAngle:entry?.kind==='dock'&&entry.finalApproach?entry.approach.heading:undefined};
}

export function MapWorkspace({api,state,connected,theme,visible,onState,driveAuthorized,startDriving,stopDriving,speed,changeSpeed,canDrive,driveRemote,driveDockCreep,dockLearningName,clearDockLearningRequest}:{
  api:<T=unknown>(path:string,body?:unknown)=>Promise<T>;state:State;connected:boolean;
  theme:string|null;visible:boolean;onState:(state:State)=>void;driveAuthorized:boolean;
  startDriving:(linear:number,angular:number)=>void;stopDriving:()=>void;
  speed:DriveSpeed;changeSpeed:(speed:DriveSpeed)=>void;
  canDrive:boolean;driveRemote:(linear:number,angular:number)=>void;driveDockCreep:(linear:number,angular:number)=>void;
  dockLearningName:string|null;clearDockLearningRequest:()=>void;
}) {
  const robotName=useRobotName();
  const [library,setLibrary]=useState<LibraryEntry[]>([]);
  const [loaded,setLoaded]=useState(false);
  const [selected,setSelected]=useState<Revision|null>(null);
  const [setup,setSetup]=useState(false);
  const [extend,setExtend]=useState(false);
  const [locating,setLocating]=useState(false);
  const [floorName,setFloorName]=useState('');
  const [grid,setGrid]=useState<Grid|null>(null);
  const [captureBase,setCaptureBase]=useState<Revision|null>(null);
  const [captureBaseError,setCaptureBaseError]=useState(false);
  const [cameraFailed,setCameraFailed]=useState(false);
  const [textureGrid,setTextureGrid]=useState<Grid|null>(null);
  const [previewGrid,setPreviewGrid]=useState<Grid|null>(null);
  const [recordingTextures,setRecordingTextures]=useState(false);
  const [previewMap,setPreviewMap]=useState<string|null>(null);
  const [editor,setEditor]=useState<Editor|null>(null);
  const [drawing,setDrawing]=useState<Drawing|null>(null);
  const [dockName,setDockName]=useState<string|null>(null);
  const [dockCapture,setDockCapture]=useState<string|null>(null);
  const [dockCreep,setDockCreep]=useState(false);
  const [brush,setBrush]=useState<-1|0|100>(0);
  const [brushSize,setBrushSize]=useState(1);
  const [cellPixels,setCellPixels]=useState(4);
  const [undo,setUndo]=useState<Grid[]>([]);
  const [redo,setRedo]=useState<Grid[]>([]);
  const previousPaint=useRef<MapPoint|null>(null);
  const [testing,setTesting]=useState(false);
  const [start,setStart]=useState<MapPoint|null>(null);
  const [goal,setGoal]=useState<MapPoint|null>(null);
  const [path,setPath]=useState<MapPoint[]|null>(null);
  const [revisions,setRevisions]=useState<{id:string;created:number;added:number|null;cleared:number|null;review:string|null}[]|null>(null);
  const [error,setError]=useState('');
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const [checkedComponent,setCheckedComponent]=useState<MappingCheck|null>(null);
  const lock=useRef(false);
  const captureFloor=state.setupFloor;
  const captureOpen=setup||Boolean(captureFloor);
  const extending=captureFloor?Boolean(state.setupBase):extend;
  const selectedBase=selected?.id===state.setupBase?selected:null;
  const comparison=selectedBase??(captureBase?.id===state.setupBase?captureBase:null);
  const mappingReady=state.simulated||Boolean(state.mappingReady&&driveAuthorized&&!state.rosRestarting);
  const active=library.find(entry=>entry.map.floor===selected?.floor)?.active;
  const map=editor?.base??selected;
  const canTeachDock=!state.simulated&&!!map&&(map.id===state.revision||map.id===active&&map.floor===state.floor);
  const dockTip=drawing?.kind==='dock'?drawing.points[0]:undefined;
  const {areas,display}=useCarpets(map,api,connected);
  const step=editor?.step??0;
  const stageKind=step>=1&&step<=3?stageKinds[step-1]:null;
  const robot=map?.id===state.revision?state.pose:null;
  const visibleRobot=connected?robot:null;
  const lastKnownPose=map&&state.lastKnownPose?.revision===map.id?state.lastKnownPose.pose:null;
  const overlay=useOverlay(api,visible&&connected&&robot&&!editor?map?.id:undefined);
  const entries=editor?.entries??map?.annotations??[];

  useEffect(()=>{setTextureGrid(null);setPreviewGrid(null);},[state.textureSession]);
  useEffect(()=>{
    setCaptureBaseError(false);
    if(!state.setupBase||selectedBase||!visible||!connected)return;
    let current=true;
    void api<Revision>('revision/'+state.setupBase)
      .then(base=>{if(current)setCaptureBase(base);})
      .catch(()=>{if(current)setCaptureBaseError(true);});
    return ()=>{current=false;};
  },[state.setupBase,selectedBase,visible,connected]);
  useEffect(()=>{if(captureFloor&&grid)setPreviewGrid(current=>current??grid);},[captureFloor,grid]);
  const textureMap=useMemo<Revision|null>(()=>state.textureSession&&captureFloor&&previewGrid?
    {id:state.textureSession,floor:captureFloor,grid:previewGrid,annotations:[]}:null,[state.textureSession,captureFloor,previewGrid]);

  function liveCamera(){
    if(state.simulated)return <p>In der Simulation gibt es kein Kamerabild.</p>;
    if(cameraFailed)return <div className="sensor-placeholder"><p>Kamera nicht verfügbar.</p>
      <button onClick={()=>setCameraFailed(false)}>Kamera erneut verbinden</button></div>;
    return visible&&connected&&<img className="video camera-panel" src="/api/camera"
      alt={`Live-Kamerabild von ${robotName}`} onError={()=>setCameraFailed(true)}/>;
  }

  function recordingViews(lidarView:ReactNode){
    return <div className="map-texture-views">
      <section className="map-capture-drive" aria-label="Live-Kamera">
        <h3>Live-Kamera</h3>
        <div className="map-texture-frame">{liveCamera()}</div>
      </section>
      <section className="map-capture-drive" aria-label="Live-Texturkarte">
        <h3>3D-LiDAR · Live-Texturen</h3>
        <div className="map-texture-frame"><Suspense fallback={<p>3D wird geladen …</p>}>{lidarView}</Suspense></div>
      </section>
    </div>;
  }

  async function run(action:()=>Promise<void>) {
    if(lock.current) return;
    lock.current=true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch(error) { setError((error as Error).message); }
    finally { lock.current=false;setBusy(false); }
  }

  async function load() {
    const rows=await api<LibraryEntry[]>('maps');
    setLibrary(rows);
    const currentMap=rows.find(row=>row.map.floor===state.floor)?.map;
    const initial=!selected&&state.revision&&currentMap?.id!==state.revision
      ?await api<Revision>('revision/'+state.revision):currentMap;
    setSelected(current=>current??initial??rows[0]?.map??null);
    setLoaded(true);
  }

  useEffect(()=>{
    if(visible&&!loaded) void run(load);
  },[visible,loaded]);
  useEffect(()=>{
    if(!visible||!loaded||busy||dockLearningName===null)return;
    clearDockLearningRequest();
    if(dockCapture)return;
    const revision=state.revision??library.find(entry=>entry.map.floor===state.floor)?.active;
    if(!revision){
      setError('Zum Einlernen muss der Roboter auf der aktiven Karte lokalisiert sein.');
      return;
    }
    if(editor||captureOpen){
      setError('Bitte zuerst die Kartenbearbeitung oder Kartenaufnahme beenden.');
      return;
    }
    void run(async()=>{
      const current=selected?.id===revision?selected:await api<Revision>('revision/'+revision);
      select(current);setTesting(false);setDockName(dockLearningName);
    });
  },[visible,loaded,busy,dockLearningName,state.revision,state.floor,library]);
  useEffect(()=>{
    if(!visible||!map||!revisions)return;
    let live=true;
    void api<NonNullable<typeof revisions>>('revisions?floor='+encodeURIComponent(map.floor)).then(rows=>{if(live)setRevisions(rows);}).catch(()=>{});
    return ()=>{live=false;};
  },[visible,state.mapUpdates,map?.floor]);

  useEffect(()=>{
    setGrid(null);
    setCameraFailed(false);
    if(!captureFloor||!visible||!connected) return;
    let current=true;
    let timer:ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result=await api<Grid>('map/live');
        if(current) setGrid(previous=>previous&&result&&previous.width===result.width&&previous.height===result.height&&
          previous.resolution===result.resolution&&previous.origin.x===result.origin.x&&previous.origin.y===result.origin.y&&
          previous.cells.every((cell,i)=>cell===result.cells[i])?previous:result);
      } catch {
        if(current) setGrid(null);
      }
      if(current) timer=setTimeout(()=>void poll(),650);
    }
    void poll();
    return ()=>{current=false;clearTimeout(timer);};
  },[captureFloor,visible,connected]);

  function resetRoute() {
    setStart(null);setGoal(null);setPath(null);
  }

  function select(next:Revision) {
    setSelected(next);setRevisions(null);resetRoute();setError('');setStatus('');setDockName(null);
  }

  function beginEdit(base:Revision,creating:boolean,position?:Drawing) {
    setTesting(false);
    resetRoute();
    setEditor({base,grid:base.grid,entries:base.annotations,step:position?4:1,creating});
    setUndo([]);setRedo([]);
    setDrawing(position??null);
    setStatus('');
  }

  function completeCapture(save:boolean) {
    stopDriving();
    void run(async()=>{
      const result=await api<{map:Revision|null;state:State}>('map/capture/finish',{floor:captureFloor,save});
      onState(result.state);
      setSetup(false);
      setExtend(false);
      if(result.map) {
        select(result.map);
        if(extending) setStatus('LiDAR-Messungen als neue Kartenversion gespeichert. Du kannst sie unter „Versionen und Roboter“ aktivieren.');
        else beginEdit(result.map,true);
        await load();
      }
    });
  }

  function updateDrawing() {
    if(!drawing||!editor) return;
    const {kind,name,points,arrival,index}=drawing;
    if((kind==='pose'||kind==='dock')&&editor.entries.some((entry,i)=>i!==index&&entry.name.toLowerCase()===name.trim().toLowerCase())){
      setError('Dieser Name ist bereits vergeben.');return;
    }
    const first=points[0],last=points.at(-1);
    const shape=kind==='room'?{vertices:points,arrival:arrival&&heading(arrival)}:
      kind==='keep-out'||kind==='carpet'?{vertices:points}:
      kind==='poi'?{center:first,radius:first&&last&&Math.hypot(last.x-first.x,last.y-first.y)}:
      kind==='dock'?{approach:first&&{...first,heading:drawing.dockAngle},finalApproach:true}:{pose:first&&{...first,heading:drawing.angle}};
    const result=annotation.safeParse({kind,name,...shape});
    if(!result.success) {
      setError(kind==='poi'?'Setze einen Mittelpunkt und einen Randpunkt im Abstand von 5 cm bis 5 m.':
        'Prüfe den Namen und zeichne eine Fläche mit mindestens drei unterschiedlichen Eckpunkten.');
      return;
    }
    if(kind==='room'&&(!arrival||!inside(arrival,points))) {
      setError('Wähle ein Navigationsziel innerhalb des Raums: Dort soll der Roboter ankommen.');
      return;
    }
    const next=[...editor.entries];
    if(index===null) next.push(result.data);
    else next[index]=result.data;
    setEditor({...editor,entries:next});
    setDrawing(null);setError('');
  }

  function putPoint(point:MapPoint) {
    if(busy) return;
    setError('');
    if(drawing) {
      if(drawing.boundary) {
        if(!inside(point,drawing.points)) { setError('Wähle ein Navigationsziel innerhalb des Raums: Dort soll der Roboter ankommen.');return; }
        setDrawing({...drawing,arrival:point});
      } else {
        const points=isPolygon(drawing.kind)?[...drawing.points,...(drawing.points.length<100?[point]:[])]:
          drawing.kind==='poi'&&drawing.points.length===1?[...drawing.points,point]:[point];
        setDrawing({...drawing,points,arrival:null});
      }
    } else if(testing&&map) {
      if(!start) {setStart(point);return;}
      setGoal(point);
      const result=corridor(map,heading(start),heading(point));
      setPath(result?[start,...carpetPlan(map,heading(start),result)]:null);
    }
  }

  function aimDock(tail:MapPoint){
    if(!drawing?.points[0])return;
    const dockAngle=dockBearing(drawing.points[0],tail);
    if(dockAngle!==undefined){setDrawing({...drawing,dockAngle});setError('');}
  }

  function save(editor:Editor) {
    if(!editor) return;
    void run(async()=>{
      const changes:[number,number][]=[];
      editor.grid.cells.forEach((value,index)=>{
        if(value!==editor.base.grid.cells[index]) changes.push([index,value]);
      });
      if(changes.length>50_000) throw new Error('Bitte höchstens 50.000 Rasterzellen auf einmal ändern und zwischendurch speichern.');
      const updated=editor.entries===editor.base.annotations&&!changes.length?editor.base:
        await api<Revision>('map/edit',{id:editor.base.id,annotations:editor.entries,changes});
      select(updated);
      setEditor(null);
      onState(await api<State>('state'));
      const floors=await api<{name:string;active:string|null}[]>('floors');
      setStatus(floors.find(row=>row.name===updated.floor)?.active===updated.id?
        'Karte gespeichert und aktive Version aktualisiert. Overview und Navigation verwenden die Änderungen.':
        'Karte als neue Version gespeichert. Zum Fahren unter „Versionen und Roboter“ aktivieren.');
      setLibrary(current=>current.map(entry=>entry.map.floor===updated.floor?{...entry,map:updated}:entry));
      await load();
    });
  }

  const locator=testing?(goal?(path?'Route gefunden. Klicke für ein anderes Ziel.':'Kein freier Pfad. Wähle ein anderes Ziel oder setze den Start zurück.'):
    start?'Klicke auf das Ziel.':'Klicke auf den Startpunkt oder übernimm die Roboterposition.'):null;
  const drawnArrival=drawing?.kind==='room'&&drawing.boundary?drawing.arrival:null;

  return <section id="map" aria-labelledby="maps-title">
    <header className="map-header">
      <div><h1 id="maps-title">Karten</h1><p>Etagen erfassen, Räume einzeichnen und Wege prüfen.</p></div>
      <button className="map-primary" disabled={captureOpen||Boolean(editor)||busy||!loaded} onClick={()=>{
        setSetup(true);setExtend(false);setFloorName('');setTesting(false);setError('');setStatus('');setCheckedComponent(null);
      }}>+ Neue Karte</button>
    </header>
    <div className="map-layout">
      <aside className="map-library" aria-label="Gespeicherte Karten">
        <h2>Gespeicherte Karten</h2>
        {!loaded?<p>Lade Karten …</p>:library.length===0?<p>Hier erscheinen deine gespeicherten Etagen.</p>:null}
        {library.map(({map:preview})=>{
          const rooms=preview.annotations.filter(entry=>entry.kind==='room').length;
          return <button type="button" className="map-tile" key={preview.floor}
          aria-pressed={selected?.floor===preview.floor&&!captureOpen} disabled={captureOpen||Boolean(editor)||busy} onClick={()=>select(preview)}>
          <MapCanvas grid={preview.grid} annotations={preview.annotations} theme={theme} thumbnail/>
          <strong>{preview.floor}</strong>
          <small>{rooms===1?'1 Raum':rooms+' Räume'}{state.revision&&state.floor===preview.floor?' · Aktiv':''}</small>
        </button>;
        })}
      </aside>

      <div className="map-work">
        {((captureOpen&&!extending)||editor?.creating)&&<ol className="map-steps" aria-label="Kartenassistent">
          {steps.map((label,index)=><li key={label} aria-current={index===step?'step':undefined} className={index<step?'map-step-done':undefined}>
            <span>{index<step?'✓':index+1}</span><div>{label}{(index===2||index===3)&&<small>Optional</small>}</div>
          </li>)}
        </ol>}
        {captureOpen?<div className="map-content">
           <h2>{extending?`${captureFloor??selected?.floor} · LiDAR-Messungen hinzufügen`:captureFloor??'Neue Karte erstellen'}</h2>
           {extending?<p className="map-instructions">{captureFloor?
             'Fahre langsam durch die geänderten oder noch unbekannten Bereiche. Links siehst du neue Wände grün und entfernte Wände rot. Die Markierungen bleiben erhalten.':
             'Stelle den Roboter in einen bereits erfassten Bereich. Er bestimmt seine Position und Blickrichtung per LiDAR. Lass ihn stehen, bis die Live-Karte erscheint.'}</p>:<ul className="map-instructions">
            <li>Stelle {robotName} auf eine ebene Fläche, öffne die Türen der Etage und starte die Aufnahme.</li>
            <li>Fahre langsam mit WASD, den Pfeiltasten oder den eingeblendeten Tasten durch alle erreichbaren Räume und Flure. Beim Loslassen hält der Roboter an.</li>
            <li>Beobachte das Kamerabild und die Live-Karte. Fahre in noch nicht erfasste Bereiche und kehre möglichst zum Startpunkt zurück, damit SLAM die Runde abgleichen kann.</li>
            <li>Halte an und prüfe die Abdeckung. Wähle dann „Aufnahme übernehmen“, um Räume, No-Go-Zonen und interessante Orte zu planen.</li>
           </ul>}
          {captureFloor?<><div className="map-capture-live">
            <section aria-label="Live-Karte">
               <h3>{extending?'Live-Karte · 3D-Wandänderungen':'Live-Karte'}</h3>
               {grid?extending?(comparison?<Suspense fallback={<p>3D wird geladen …</p>}>
                 <Map3D map={comparison} pose={state.setupPose} liveGrid={grid} compareWalls light={theme==='light'}/>
               </Suspense>:<div className="map-empty" role="status">{captureBaseError?'Die Ausgangskarte konnte nicht geladen werden.':'Ausgangskarte wird geladen …'}</div>):
                 <div className="map-board"><MapCanvas grid={grid} theme={theme} robot={state.setupPose}/></div>:
                <div className="map-empty" role="status">{connected?'Warte auf die erste SLAM-Karte …':'Verbindung unterbrochen. Die Aufnahme kann nach dem Wiederverbinden fortgesetzt werden.'}</div>}
            </section>
             <section className="map-capture-drive" aria-label="Fahrsteuerung">
               <h3>{recordingTextures?'Fahrsteuerung':'Live-Kamera'}</h3>
               {!recordingTextures&&liveCamera()}
              <DriveKeypad mapping simulated={state.simulated} speed={speed} changeSpeed={changeSpeed}
                enabled={visible&&connected&&!busy&&mappingReady&&(state.simulated||Boolean(grid&&state.setupPose))}
                status={!connected?'Verbindung unterbrochen':
                  state.mappingChecks?.motor===false?'Warte auf den Motorcontroller …':
                    mappingReady?'Warte auf die SLAM-Position …':'Fahrsteuerung oder SLAM nicht verfügbar'}
                start={startDriving} stop={stopDriving}/>
            </section>
           </div>
             {textureMap&&!state.simulated&&<>
               <TextureRecording key={textureMap.id} api={api} target={textureMap.id} revision={null} floor={captureFloor}
                 enabled={visible&&connected&&!busy} canCapture={Boolean(grid)} onGrid={setTextureGrid}
                 onRecordingChange={setRecordingTextures}/>
               {recordingTextures?recordingViews(<Map3D map={textureMap} pose={state.setupPose} cameraView
                 liveGrid={grid} textureGrid={textureGrid} textureBase={state.setupBase??undefined}/>):<details open>
                 <summary>3D-Vorschau mit Kameratexturen</summary>
                 <Suspense fallback={<p>3D wird geladen …</p>}><Map3D map={textureMap} pose={state.setupPose}
                   followRobot liveGrid={grid} textureGrid={textureGrid} textureBase={state.setupBase??undefined}/></Suspense>
               </details>}
             </>}
             <div className="map-actions"><button disabled={busy||!connected} onClick={()=>completeCapture(false)}>Aufnahme verwerfen</button>
              <button className="map-primary" disabled={busy||!grid||!connected} onClick={()=>completeCapture(true)}>Aufnahme übernehmen</button></div>
          </>:<>
             <form onSubmit={event=>{event.preventDefault();void run(async()=>{
               if(extending&&selected) {
                 setLocating(true);
                 try {onState(await api<State>('map/extend',{id:selected.id}));}
                 finally {setLocating(false);}
               } else if(!extending) onState(await api<State>('map/capture',{floor:floorName}));
             });}}>
               {!extending&&<label>Etagenname<input placeholder="z. B. Erdgeschoss" value={floorName} onChange={event=>setFloorName(event.target.value)} maxLength={80} required autoFocus/></label>}
               <button type="button" onClick={()=>{setSetup(false);setExtend(false);setError('');}} disabled={busy}>Abbrechen</button>
                <button className="map-primary" disabled={busy||!(extending?selected:floorName.trim())||!connected||(!mappingReady&&!state.lidar?.idle)}>
                 {extending?'Automatisch lokalisieren und aufnehmen':'LiDAR-Aufnahme starten'}
               </button>
             </form>
             {locating&&<p role="status">Der Roboter sucht seine Position auf der Karte …</p>}
            {!state.simulated&&<>
              {!connected&&<p role="status">Warte auf die Verbindung zum Roboter.</p>}
              {connected&&!driveAuthorized&&<p role="status">Die Fahrsteuerung ist nur aus dem freigegebenen lokalen Netz verfügbar.</p>}
              <ul className="map-checks" aria-label="Voraussetzungen für die Aufnahme">
                {mappingCheckNames.map(key=>{
                  const {label,hint}=mappingComponents[key];
                  const ready=connected&&!state.rosRestarting?state.mappingChecks?.[key]:undefined;
                  return <li key={key}>
                    <strong>{label}</strong>
                    <span className={ready===undefined?undefined:ready?'map-check-ready':'map-check-unready'}>
                      {ready===undefined?'Unbekannt':ready?'● Bereit':'● Nicht bereit'}
                    </span>
                    <button type="button" aria-label={`${label} prüfen`} disabled={busy||!connected} onClick={()=>void run(async()=>{
                      setCheckedComponent(null);
                      onState(await api<State>('state'));
                      setCheckedComponent(key);
                    })}>Prüfen</button>
                    {checkedComponent===key&&<small role="status">
                      {ready===undefined?'Kein aktueller Status verfügbar.':ready?`${label}: Prüfung erfolgreich.`:hint}
                    </small>}
                  </li>;
                })}
              </ul>
              <button type="button" className="map-restart" disabled={busy||!connected||state.rosRestarting} onClick={()=>{
                if(!window.confirm('ROS neu starten? LiDAR, SLAM und Motorcontroller sind kurz nicht verfügbar.')) return;
                void run(async()=>{
                  setStatus('');
                  setCheckedComponent(null);
                  onState(await api<State>('ros/restart',{}));
                  setStatus('ROS-Neustart angefordert. Die Bereitschaft wird automatisch aktualisiert.');
                });
              }}>{state.rosRestarting?'ROS wird neu gestartet …':'ROS neu starten'}</button>
            </>}
          </>}
        </div>:map?<div className="map-content">
          <div className="map-title">
            <div><h2>{map.floor}</h2><p>{editor?(step===5?'Raster bearbeiten':editor.creating?steps[step]:'Karte bearbeiten · '+steps[step]):testing?'Testnavigation':map.id===state.revision?'Aktive Karte':'Gespeicherte Karte'}</p></div>
             {!editor&&<div className="map-actions">
               {map.id!==state.revision&&<button disabled={busy||!connected} onClick={()=>void run(async()=>{
                 onState(await api<State>('map/activate',{floor:map.floor,id:map.id}));
                 await load();
                 setStatus(`„${map.floor}“ ist jetzt die aktive Karte.`);
               })}>Als aktive Karte festlegen</button>}
               <button disabled={busy} onClick={()=>{
                 setSetup(true);setExtend(true);
                 setTesting(false);resetRoute();setError('');setStatus('');setCheckedComponent(null);
               }}>LiDAR-Messungen hinzufügen</button>
              <button aria-pressed={testing} onClick={()=>{setTesting(!testing);resetRoute();setError('');}}>Testnavigation</button>
              <button className="map-primary" disabled={busy} onClick={()=>beginEdit(map,false)}>Bearbeiten</button>
            </div>}
          </div>
          {editor&&!editor.creating&&<nav className="map-edit-tabs" aria-label="Kartenbereiche">
            {steps.slice(1).map((label,index)=><button key={label} aria-pressed={step===index+1} disabled={Boolean(drawing)||busy}
              onClick={()=>setEditor({...editor,step:index+1})}>{label}</button>)}
            <button aria-pressed={step===5} disabled={Boolean(drawing)||busy} onClick={()=>setEditor({...editor,step:5})}>Raster bearbeiten</button>
          </nav>}
          {testing&&<div className="map-instructions">
            <p role="status">{locator}</p><small>Die Route wird auf der gespeicherten Karte berechnet. Der Roboter bleibt stehen.</small>
            <div className="map-actions">{robot&&<button onClick={()=>{resetRoute();setStart(robot);}}>Roboterposition als Start</button>}
              {start&&<button onClick={resetRoute}>Start und Ziel zurücksetzen</button>}</div>
          </div>}
          {editor&&step===5&&<div className="map-instructions">
            <p>Male mit gedrückter Maustaste oder dem Finger direkt ins Raster. Eine Zelle entspricht {(editor.grid.resolution*100).toFixed(0)} cm.</p>
            <p>Nur tatsächlich freie Stellen freigeben – keine Wände oder Treppen übermalen. No-Go-Zonen bleiben bestehen. Bearbeitest du die aktive Version, werden die Änderungen beim Speichern auch für Overview und Navigation übernommen.</p>
            <div className="map-actions" aria-label="Rasterwerkzeuge">
              {([['Frei',0],['Belegt',100],['Unbekannt',-1]] as const).map(([label,value])=>
                <button key={label} disabled={busy} aria-pressed={brush===value} onClick={()=>setBrush(value)}>{label}</button>)}
              <label>Pinselgröße <select value={brushSize} disabled={busy} onChange={event=>setBrushSize(Number(event.target.value))}>
                {[1,3,5,9].map(size=><option key={size} value={size}>{size} × {size} Zellen</option>)}
              </select></label>
              <label>Zoom <select value={cellPixels} onChange={event=>setCellPixels(Number(event.target.value))}>
                {[2,4,8,12,20].map(size=><option key={size} value={size}>{size} px / Zelle</option>)}
              </select></label>
              <button disabled={busy||!undo.length} onClick={()=>{
                setRedo(current=>[...current,editor.grid]);
                setEditor({...editor,grid:undo.at(-1)!});setUndo(undo.slice(0,-1));
              }}>Rückgängig</button>
              <button disabled={busy||!redo.length} onClick={()=>{
                setUndo(current=>[...current,editor.grid]);
                setEditor({...editor,grid:redo.at(-1)!});setRedo(redo.slice(0,-1));
              }}>Wiederholen</button>
            </div>
          </div>}
          {editor&&step!==5&&!drawing&&<div className="map-instructions">
            <p>{step===1?'Zeichne für jeden Raum den Umriss und vergib einen Namen. Wähle danach, wo der Roboter ankommen soll, wenn du ihn in diesen Raum schickst.':
              step===2?'No-Go-Zonen sind gesperrt. Zeichne Teppiche entlang der Kanten ein: Der Roboter kann sie umfahren oder möglichst gerade befahren.':
              step===3?'Markiere wichtige Orte, etwa einen Schreibtisch oder den Eingang.':
              'Prüfe die Karte und speichere deine Änderungen. Sie erscheint links in der Kartenliste.'}</p>
            {step===2&&<button className="map-outline" disabled={busy} onClick={()=>{setDrawing(editDrawing('carpet',null));setError('');}}>+ Teppich hinzufügen</button>}
            {step===4&&<button className="map-outline" disabled={busy} onClick={()=>{setDrawing(editDrawing('pose',null));setError('');}}>+ Position hinzufügen</button>}
            {stageKind&&<button className="map-outline" disabled={busy} onClick={()=>{setDrawing(editDrawing(stageKind,null));setError('');}}>+ {kinds[stageKind]} hinzufügen</button>}
          </div>}
          {drawing&&<div className="map-instructions map-drawing" style={{borderInlineStartColor:`var(${mapColors[drawing.kind]})`}}>
            <label>Name für {kinds[drawing.kind]}<input maxLength={80} value={drawing.name} onChange={event=>setDrawing({...drawing,name:event.target.value})} autoFocus/></label>
            {(drawing.kind==='pose'||drawing.kind==='dock')&&<label className="dock-checkbox">
              <input type="checkbox" checked={drawing.kind==='dock'} onChange={event=>{
                setError('');
                setDrawing({...drawing,kind:event.target.checked?'dock':'pose'});
              }}/><span>Als Ladestation speichern</span>
            </label>}
            {drawing.kind==='dock'&&drawing.points.length>0&&<label>Anfahrtrichtung: {Math.round((drawing.dockAngle??0)*180/Math.PI)}°
              <input type="range" min="-180" max="180" value={Math.round((drawing.dockAngle??0)*180/Math.PI)}
                onChange={event=>setDrawing({...drawing,dockAngle:Number(event.target.value)*Math.PI/180})}/>
            </label>}
            {drawing.kind==='dock'&&drawing.index!==null&&entries.some((entry,i)=>i===drawing.index&&entry.kind==='dock'&&entry.corner)&&
              <p>Diese Ecke ist eingelernt. Wenn du Ladepunkt oder Richtung änderst, musst du die Ecke am Ladekontakt neu einlernen.</p>}
            {drawing.kind==='pose'&&<label>Ausrichtung: {Math.round(drawing.angle*180/Math.PI)}°
              <input type="range" min="-180" max="180" value={Math.round(drawing.angle*180/Math.PI)}
                onChange={event=>setDrawing({...drawing,angle:Number(event.target.value)*Math.PI/180})}/>
            </label>}
            <p role="status">{drawing.boundary?(drawing.arrival?'Navigationsziel gesetzt. Klicke an eine andere Stelle im Raum, um es zu verschieben.':
              'Wähle das Navigationsziel: Klicke im Raum auf die Stelle, an der der Roboter ankommen soll.'):
              isPolygon(drawing.kind)?`Klicke die Eckpunkte der Reihe nach an. Ab drei Punkten schließt sich die Fläche. (${drawing.points.length} gesetzt)`:
              drawing.kind==='poi'?(drawing.points.length===1?'Klicke auf den Rand des gewünschten Bereichs.':'Setze den Mittelpunkt oder klicke erneut, um den Kreis neu zu zeichnen.'):
               drawing.kind==='dock'?(drawing.points.length?
                 '2. Ziehe den weißen Griff auf die Anfahrseite. Der 30-cm-Pfeil zeigt zum festen roten Ladepunkt.':
                 '1. Tippe auf den Ladepunkt. Dort wird die Pfeilspitze fixiert.'):'Klicke auf die gewünschte Position.'}</p>
            {drawing.kind==='room'&&<small>{drawing.boundary?
              `Wenn du den Roboter ${drawing.name.trim()?`in „${drawing.name.trim()}“`:'in diesen Raum'} schickst, fährt er zu diesem Punkt. Wähle eine freie, gut erreichbare Stelle mit Abstand zu Wänden und Möbeln.`:
              'Schritt 1 von 2: Raumumriss zeichnen. Danach legst du das Navigationsziel im Raum fest.'}</small>}
            <div className="map-actions">
              <button onClick={()=>{setDrawing(null);setError('');}}>Abbrechen</button>
              <button disabled={!drawing.points.length} onClick={()=>{
                setDrawing(drawing.boundary?{...drawing,boundary:false,arrival:null}:{...drawing,points:drawing.points.slice(0,-1),arrival:null,dockAngle:undefined});setError('');
              }}>{drawing.boundary?'Ecken weiter bearbeiten':'Letzten Punkt entfernen'}</button>
              {drawing.points.length>0&&<button onClick={()=>setDrawing({...drawing,points:[],arrival:null,boundary:false,dockAngle:undefined})}>Neu zeichnen</button>}
              {drawing.kind==='room'&&!drawing.boundary?<button className="map-primary" disabled={drawing.points.length<3} onClick={()=>setDrawing({...drawing,boundary:true})}>Weiter: Navigationsziel wählen</button>:
                <button className="map-primary" disabled={!drawing.name.trim()||(drawing.kind==='room'?!drawing.arrival:
                  isPolygon(drawing.kind)?drawing.points.length<3:drawing.kind==='poi'?drawing.points.length<2:
                  !drawing.points.length||drawing.kind==='dock'&&drawing.dockAngle===undefined)} onClick={updateDrawing}>
                  {drawing.kind==='dock'?'3. Ladestation übernehmen':`${kinds[drawing.kind]} übernehmen`}</button>}
            </div>
          </div>}
           {overlay&&<LiveKey/>}
          {dockTip?<DockApproachEditor map={{...map,grid:editor?.grid??map.grid,annotations:entries}}
            theme={theme} tip={{...dockTip,heading:drawing?.dockAngle??0}} onAim={busy?undefined:aimDock}/>:
          <div className="map-board" style={editor&&step===5?{overflow:'auto',maxHeight:600,justifyContent:'flex-start',alignItems:'flex-start'}:undefined}>
            <MapCanvas overlay={overlay} grid={editor?.grid??map.grid} theme={theme}
              annotations={[...entries.filter((_,index)=>index!==drawing?.index),...areas]}
            cellPixels={editor&&step===5?cellPixels:undefined}
             marks={drawing?.points} drawing={drawing?.kind} robot={visibleRobot??lastKnownPose} lastKnown={!visibleRobot} arrival={drawnArrival} start={start} goal={goal} path={path}
            onPoint={drawing||testing?putPoint:undefined}
            onPaint={editor&&step===5&&!busy?point=>{
              const from=previousPaint.current??point;
              previousPaint.current=point;
              setEditor(current=>current?{...current,grid:paintGrid(current.grid,from,point,brushSize,brush)}:current);
            }:undefined}
            onPaintStart={()=>{if(editor&&step===5) {setUndo(current=>[...current.slice(-29),editor.grid]);setRedo([]);previousPaint.current=null;}}}
            onPaintEnd={()=>{previousPaint.current=null;}}/></div>}
          <div className="map-legend" aria-label="Kartenlegende">
            <span style={{color:`var(${mapColors.carpet})`}}>● Teppich · manuell</span><CarpetKey count={areas.length}/>
            <span style={{color:`var(${mapColors.room})`}}>● Raum</span><span style={{color:`var(${mapColors['keep-out']})`}}>● No-Go-Zone</span>
            <span style={{color:`var(${mapColors.poi})`}}>● Interessanter Ort</span>
            <span style={{color:`var(${mapColors.pose})`}}>● Gespeicherte Position</span><span>⚡ Ladestation</span>{testing&&<span className="map-route-key">━ Testroute</span>}
          </div>
           {!editor&&!testing&&<div className="map-instructions">
             <h3>Gespeicherte Positionen</h3>
             {!entries.some(entry=>entry.kind==='pose'||entry.kind==='dock')&&<p>Noch keine Positionen oder Ladestationen gespeichert.</p>}
             <ul className="map-features">{entries.map((entry,index)=>(entry.kind==='pose'||entry.kind==='dock')&&
              <li key={index}><strong>{entry.name}</strong><small>{entry.kind==='dock'?entry.recording?'⚡ Anfahrt aufgenommen':entry.corner?
                `⚡ Ecke eingelernt · ${Math.round(entry.corner.entryDistance*100)} cm Anfahrt · ${Math.round(entry.approach.heading*180/Math.PI)}°`:
                '⚡ Ladestation':`${Math.round(entry.pose.heading*180/Math.PI)}°`}</small>
                 {entry.kind==='dock'&&canTeachDock&&
                   <button disabled={busy||!connected||dockCapture!==null} onClick={()=>setDockName(entry.name)}>Anfahrt aufnehmen</button>}
                <button disabled={busy} aria-label={`Position „${entry.name}“ bearbeiten`}
                  onClick={()=>beginEdit(map,false,editDrawing(entry.kind,index,entry))}>Bearbeiten</button>
                <DeletePosition name={entry.name} disabled={busy||!connected}
                  onDelete={()=>save({base:map,grid:map.grid,entries:entries.filter((_,i)=>i!==index),step:4,creating:false})}/>
              </li>)}</ul>
             <button disabled={busy} onClick={()=>beginEdit(map,false,editDrawing('pose',null))}>+ Position hinzufügen</button>
              {canTeachDock&&(dockName===null?
                <button disabled={busy||!connected} onClick={()=>setDockName('Ladestation')}>⚡ Ladestation einlernen</button>:
               <form className="map-dock-learning" onSubmit={event=>{
                 event.preventDefault();
                  if(!dockName.trim()||!connected||busy)return;
                  void run(async()=>{
                    if(!dockCapture){
                      const result=await api<{id:string}>('docking/record',{action:'start',revision:map.id});
                      setDockCapture(result.id);
                      setStatus('');
                      return;
                    }
                    const result=await api<LearnedDock>('docking/record',{action:'save',id:dockCapture,name:dockName.trim(),replace:existingDock(map,dockName),atDock:true});
                    setDockCapture(null);
                    const updated=await api<Revision>('revision/'+result.revision);
                   select(updated);setDockName(null);
                   onState(await api<State>('state'));
                   await load();
                    setStatus(`„${result.station.name}“ mit aufgezeichneter Anfahrt gespeichert.`);
                 });
               }}>
                 <label>Name der Ladestation<input autoFocus required disabled={busy} maxLength={80} value={dockName} onChange={event=>setDockName(event.target.value)}/></label>
                  <p role="status">{busy&&!dockCapture?'LiDAR wird aufgeweckt. Bitte stehen bleiben, bis der Startpunkt bestätigt ist.':dockCapture
                    ?'Fahre langsam bis zum Ladekontakt und lass die Fahrtaste los. Bestätige dann, dass der Roboter an der Station steht. Die Fahrt darf bis zu 60 Sekunden dauern.'
                    :'Fahre zum gewünschten Startpunkt. Richte den Roboter so aus, wie er später anfahren soll, und halte an. Beim Aufnahmestart werden Position und Richtung übernommen.'}</p>
                  {existingDock(map,dockName)&&<small>Die bisherige Station wird beim Speichern ersetzt.</small>}
                  <DriveKeypad mapping enabled={visible&&canDrive&&!busy} status="Warte auf die Fahrsteuerung …"
                    speed={speed} changeSpeed={next=>{setDockCreep(false);changeSpeed(next);}}
                    extraSlow={{active:dockCreep,select:()=>setDockCreep(true)}}
                    start={dockCreep?driveDockCreep:driveRemote} stop={stopDriving}/>
                  <div className="map-actions">
                    <button type="button" disabled={busy} onClick={()=>void run(async()=>{
                      try{if(dockCapture)await api('docking/record',{action:'cancel',id:dockCapture});}
                      finally{setDockCapture(null);setDockName(null);}
                    })}>Abbrechen</button>
                    <button className="map-primary" disabled={busy||!connected||!dockName.trim()}>
                      {dockCapture?'Ich bin am Ladekontakt – Anfahrt speichern':'Startpunkt übernehmen und aufnehmen'}</button>
                 </div>
               </form>)}
           </div>}
           {!editor&&!testing&&<details key={map.id} className="map-details map-preview-tools"
             open={previewMap===map.id} onToggle={event=>{
               if(event.currentTarget.open)setPreviewMap(map.id);
               else setPreviewMap(current=>current===map.id?null:current);
             }}>
             <summary>3D-Vorschau und Kamerabilder</summary>
             {previewMap===map.id&&<>
               <p>Kamerabilder zeigen in der 3D-Ansicht, wie es an den aufgenommenen Stellen aussieht.</p>
               {!recordingTextures&&<Suspense fallback={<p>3D wird geladen …</p>}>
                 <Map3D overlay={overlay} map={display??map} pose={visibleRobot} lastKnownPose={lastKnownPose}/>
               </Suspense>}
               {!state.simulated&&<TextureRecording api={api} target={map.id} revision={map.id} floor={null}
                 enabled={visible&&connected&&!busy} canCapture={map.id===state.revision} onRecordingChange={setRecordingTextures}>
                 {recordingViews(<Map3D map={display??map} cameraView pose={connected?state.texturePose??visibleRobot:null}/>)}
                 <div className="map-capture-drive map-texture-controls">
                   <h3>Fahrsteuerung</h3>
                   <DriveKeypad mapping enabled={visible&&canDrive} status="Warte auf die Fahrsteuerung …"
                     speed={speed} changeSpeed={changeSpeed} start={driveRemote} stop={stopDriving}/>
                 </div>
               </TextureRecording>}
             </>}
           </details>}
          {editor&&step!==5&&!drawing&&<ul className="map-features">{entries.map((entry,index)=>(stageKind===null||entry.kind===stageKind||step===2&&entry.kind==='carpet')&&
            <li key={index}><span style={{color:`var(${mapColors[entry.kind]})`}}>●</span><strong>{entry.name}</strong><small>{kinds[entry.kind]}</small>
              <button disabled={busy} onClick={()=>setDrawing(editDrawing(entry.kind,index,entry))}>Bearbeiten</button>
              <button disabled={busy} aria-label={entry.name+' entfernen'} onClick={()=>setEditor({...editor,entries:entries.filter((_,i)=>i!==index)})}>Entfernen</button></li>)}</ul>}
          {editor?<footer className="map-footer">
            <button disabled={busy||Boolean(drawing)} onClick={()=>{
              if((editor.entries!==editor.base.annotations||editor.grid!==editor.base.grid)&&!window.confirm('Ungespeicherte Änderungen verwerfen?')) return;
              setEditor(null);setError('');
            }}>{editor.creating?'Später weiterbearbeiten':'Abbrechen'}</button>
            {editor.creating&&step>1&&<button disabled={Boolean(drawing)||busy} onClick={()=>setEditor({...editor,step:step-1})}>Zurück</button>}
            {editor.creating&&step<4?<button className="map-primary" disabled={Boolean(drawing)||busy||
              (step===1&&!entries.some(entry=>entry.kind==='room'))}
              onClick={()=>setEditor({...editor,step:step+1})}>{step===2&&!entries.some(entry=>entry.kind==='keep-out'||entry.kind==='carpet')||
                step===3&&!entries.some(entry=>entry.kind==='poi')?'Überspringen':'Weiter'}</button>:
              <button className="map-primary" disabled={Boolean(drawing)||busy} onClick={()=>save(editor)}>Karte speichern</button>}
          </footer>:!testing&&<details key={map.floor} className="map-details" onToggle={event=>{
            if(event.currentTarget.open) void run(async()=>setRevisions(await api('revisions?floor='+encodeURIComponent(map.floor))));
          }}>
             <summary>Versionen und Roboter</summary>
            <div className="map-actions">
              {revisions&&<select aria-label="Kartenversion" value={map.id} disabled={busy} onChange={event=>{
                const id=event.target.value;void run(async()=>{setSelected(await api('revision/'+id));resetRoute();setStatus('');});
              }}>{revisions.map(item=><option key={item.id} value={item.id}>{new Date(item.created).toLocaleString('de-DE')} · {item.id.slice(0,6)}{item.added!=null?` · LiDAR +${item.added} −${item.cleared}`:''}{item.review?' · '+item.review:''}{item.id===active?' · Aktiv':''}</option>)}</select>}
              <button disabled={busy||map.id===active} onClick={()=>void run(async()=>{
                onState(await api<State>('map/activate',{floor:map.floor,id:map.id}));await load();setStatus('Kartenversion aktiviert.');
              })}>Version aktivieren</button>
              <button disabled={busy||map.id===active} onClick={()=>void run(async()=>{
                if(!confirm('Diese Version als neue Kopie wiederherstellen und aktivieren?'))return;
                const result=await api<{map:Revision;state:State}>('map/restore',{floor:map.floor,id:map.id});
                onState(result.state);select(result.map);await load();setRevisions(await api('revisions?floor='+encodeURIComponent(map.floor)));setStatus('Kopie wiederhergestellt und aktiviert.');
              })}>Wiederherstellen</button>
              <button disabled={busy||map.id===active||!revisions||revisions.length<2} onClick={()=>void run(async()=>{
                if(!confirm('Diese Kartenversion endgültig löschen?'))return;
                await api('map/delete-version',{floor:map.floor,id:map.id});
                const rows=await api<NonNullable<typeof revisions>>('revisions?floor='+encodeURIComponent(map.floor));
                select(await api('revision/'+(active??rows[0].id)));setRevisions(rows);await load();setStatus('Version gelöscht.');
               })}>Version löschen</button>
               <button disabled={busy||!connected||recordingTextures} onClick={()=>void run(async()=>{
                 if(!confirm(`Karte „${map.floor}“ mit allen Versionen, Markierungen und Texturen endgültig löschen?`))return;
                 const result=await api<{maps:LibraryEntry[];state:State}>('map/delete',{floor:map.floor});
                 onState(result.state);
                 setLibrary(result.maps);
                 setSelected((result.maps.find(({map})=>map.floor===result.state.floor)??result.maps[0])?.map??null);
                 setRevisions(null);
                 resetRoute();
                 setStatus(`Karte „${map.floor}“ gelöscht.`);
               })}>Karte löschen</button>
              <button disabled={busy||!active} onClick={()=>void run(async()=>{
                await api('command/relocalize',{floor:map.floor});setStatus('Lokalisierung angefragt.');
              })}>Roboter lokalisieren</button>
            </div>
          </details>}
        </div>:<div className="map-empty"><h2>Deine erste Karte</h2><p>Erstelle eine LiDAR-Aufnahme, zeichne Räume ein und speichere die Karte unter dem Namen der Etage.</p></div>}
        {error&&<p className="map-feedback" role="alert">{error}</p>}
        {status&&<p className="map-feedback" role="status">{status}</p>}
        {!captureOpen&&!editor&&state.proposals.map(proposal=><div className="map-actions map-proposal" key={proposal.id}>
          <span>{proposal.zone.name} · {kinds[proposal.zone.kind]}</span>
          <button disabled={busy} onClick={()=>void run(async()=>{
            select(await api<Revision>('map/proposal',{id:proposal.id,approve:true}));await load();
          })}>Vorschlag übernehmen</button>
          <button disabled={busy} onClick={()=>void run(async()=>{await api('map/proposal',{id:proposal.id,approve:false});})}>Verwerfen</button>
        </div>)}
      </div>
    </div>
  </section>;
}
