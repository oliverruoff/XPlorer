import {useEffect,useState} from 'react';
import type {Robot} from '../server/robot.ts';
import type {Pose} from '../server/schema.ts';
import {tripTracker} from './trip-progress.ts';

function RouteIcon({points,pose}:{points:Pose[];pose:Pose|null}){
  const end=points.at(-1);
  if(!end)return <div className="trip-icon"/>;
  let left=end.x,right=end.x,top=end.y,bottom=end.y;
  for(const p of points){
    left=Math.min(left,p.x);right=Math.max(right,p.x);
    bottom=Math.min(bottom,p.y);top=Math.max(top,p.y);
  }
  const scale=54/Math.max(.1,right-left,top-bottom);
  const x=(p:Pose)=>40+(p.x-(left+right)/2)*scale;
  const y=(p:Pose)=>40-(p.y-(top+bottom)/2)*scale;
  return <svg className="trip-icon" viewBox="0 0 80 80" aria-hidden="true">
    <polyline points={points.map(p=>`${x(p)},${y(p)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="4" strokeLinejoin="round"/>
    <circle cx={x(points[0])} cy={y(points[0])} r="4" fill="white" stroke="currentColor" strokeWidth="2"/>
    <circle cx={x(end)} cy={y(end)} r="6" fill="#ed5263" stroke="white" strokeWidth="2"/>
    {pose&&<circle cx={x(pose)} cy={y(pose)} r="7" fill="currentColor" stroke="white" strokeWidth="2.5"/>}
  </svg>;
}

const clock=new Intl.DateTimeFormat('de-DE',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
export function TripCard({job,pose,simulated,connected,pending,control}:{
  job:NonNullable<Robot['job']>;pose:Pose|null;simulated:boolean;connected:boolean;pending:boolean;
  control:(action:'pause'|'resume'|'cancel')=>void;
}){
  const done=job.status==='completed',paused=job.status==='paused';
  const active=job.status==='running'||paused;
  const waiting=active&&job.detail?.startsWith('Pi-Hilfe: ');
  const docking=job.action==='dock';
  const undocking=job.action==='undock';
  const showProgress=!docking&&!undocking;
  const title=done?(docking?'Ladekontakt bestätigt':undocking?'Ausgedockt':'Ziel erreicht'):job.status==='localization required'?'Lokalisierung nötig':
    job.status==='blocked'?'Navigation blockiert':job.status==='cancelled'?'Navigation abgebrochen':
    !connected?'Offline':paused?'Pausiert':waiting?'Warte auf Pi-Hilfe':docking?'Ladestation wird angefahren':
    undocking?'Dockingstation wird verlassen':'Unterwegs';
  const [visible,setVisible]=useState(!done);
  const [track]=useState(()=>tripTracker(simulated));
  const [stats,setStats]=useState<ReturnType<typeof track>>(null);
  const points=job.route?.points;
  useEffect(()=>{
    if(!done)return;
    const timer=setTimeout(()=>setVisible(false),5000);
    return ()=>clearTimeout(timer);
  },[done]);
  useEffect(()=>{
    if(!active)return;
    const sample=track(points??[],pose,performance.now(),connected&&!paused&&!waiting);
    if(connected)setStats(previous=>(paused||waiting)&&previous?previous:sample);
  },[active,paused,waiting,pose,points,track,connected]);
  if(!visible)return null;
  const percent=done?100:stats?.percent??0;
  const seconds=stats?.seconds??0;
  const duration=seconds>=60?`${Math.floor(seconds/60)} min ${seconds%60} s`:`${seconds} s`;
  return <aside className="trip-card" data-state={job.status} aria-label="Navigationsstatus">
    {done?<div className="trip-icon" aria-hidden="true">✓</div>:<RouteIcon points={points??[]} pose={pose}/>}
    <div className="trip-info">
      <div className="trip-title"><strong role="status">{title}</strong>{showProgress&&(active||done)&&<b>{percent} %</b>}</div>
      {showProgress&&(active||done)&&<div className="trip-bar" role="progressbar" aria-label="Fahrfortschritt" aria-valuenow={percent}><div style={{width:percent+'%'}}/></div>}
      {job.detail&&<div role="status">{job.detail}</div>}
      {active&&!waiting&&showProgress&&<div className="trip-time">{!connected?'Verbindung unterbrochen':!stats?'Route wird ermittelt …':paused?
        `Noch ca. ${duration} Fahrt`:<><span>Noch ca. {duration}</span><span>Ankunft ≈ {clock.format(Date.now()+seconds*1000)}</span></>}</div>}
    </div>
    {active&&<div className="trip-actions">
      <button disabled={!connected||pending} onClick={()=>control(paused?'resume':'pause')}><span aria-hidden="true">{paused?'▶':'Ⅱ'}</span> {paused?'Weiter':'Pause'}</button>
      <button disabled={!connected} onClick={()=>control('cancel')}><span aria-hidden="true">■</span> Stopp</button>
    </div>}
    {!active&&!done&&<div className="trip-actions"><button onClick={()=>setVisible(false)}>Schließen</button></div>}
  </aside>;
}
