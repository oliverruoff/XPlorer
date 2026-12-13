import React,{useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import Map3D from '../web/map-3d.tsx';
import type {simulate} from './world.ts';
const titles={home:'Erdgeschoss_v1',rugEntry:'Teppich · schräge Anfahrt',rugTurn:'Teppich · auf der Stelle drehen',rugBypass:'Teppich · Umweg',rugHigh:'Teppich · zu hohe Kante',rugHome:'Erdgeschoss · Testteppich',free:'Freie Fahrt',detour:'Unerwartetes Hindernis',door:'Tür öffnet nach Blockade',closed:'Durchgang bleibt versperrt',blind:'LiDAR-Ausfall',stall:'Räder blockiert',reset:'Odometrie zurückgesetzt',cancel:'Fahrt abgebrochen'};
type Run=Awaited<ReturnType<typeof simulate>>;
function Replay({run}:{run:Run}){
  const {frames,scenario,incidents,error,goal,timing}=run;
  const seed=params.get('seed')??'42',click=params.get('click')==='1';
  const profiles={ideal:'Direktes Feedback',bridge:'100 ms · Motornachlauf',slow:'200 ms · verzögert',rough:'100 ms · Schlupf & Messfehler'};
  const carpet=scenario.startsWith('rug'),marked=params.get('marked')!=='0';
  const home=scenario==='home',rooms=run.map.annotations.filter(a=>a.kind==='room');
  const [from,start]=useState(run.from),[to,target]=useState(run.to);
  const [i,set]=useState(home?0:frames.length-1),[playing,play]=useState(false);
  const f=frames[i],end=i===frames.length-1;
  const incident=incidents.find(e=>e.time<=f.t);
  const map=useMemo(()=>{
    const grid=run.map.grid;
    if(!f.obstacle)return run.map;
    return {...run.map,grid:{...grid,cells:grid.cells.map((v,n)=>{
      const x=n%grid.width,y=Math.floor(n/grid.width);
      return x>=40&&x<=44&&(scenario!=='detour'||y>=23&&y<=32)?100:v;
    })}};
  },[f.obstacle,run]);
  useEffect(()=>{
    if(!playing)return;if(end){play(false);return;}
    const id=setTimeout(()=>set(i+1),Math.min(500,frames[i+1].t-f.t));return ()=>clearTimeout(id);
  },[playing,i]);
  return <><header>XPLORER / NAVIGATION LAB<select value={scenario} onChange={e=>location.search='?case='+e.target.value}>{Object.entries(titles).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></header>
    {home?<><h1>{rooms[run.from].name} → {rooms[run.to].name}{click?' · Kartenpunkt':''}</h1>
      <form style={{marginBottom:15}} method="get"><input type="hidden" name="case" value="home"/>
        <label>Start <select name="from" value={from} onChange={e=>start(+e.target.value)}>{rooms.map((r,j)=><option key={j} value={j}>{r.name}</option>)}</select></label>{' '}
        <label>Ziel <select name="to" value={to} onChange={e=>target(+e.target.value)}>{rooms.map((r,j)=><option key={j} value={j}>{r.name}</option>)}</select></label>{' '}
        <select name="timing" aria-label="Sensorprofil" defaultValue={timing}>{Object.entries(profiles).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>{' '}
        <label>Seed <input name="seed" type="number" style={{width:68}} defaultValue={seed}/></label>{' '}
        <label><input name="click" type="checkbox" value="1" defaultChecked={click}/> Kartenpunkt</label>{' '}
        <button disabled={from===to}>Simulieren</button> <small> · Treppe gesperrt</small></form></>:<h1>{titles[scenario]}</h1>}
    {carpet&&<div style={{marginBottom:12}}><button onClick={()=>location.search=`?case=${scenario}&marked=${marked?0:1}&timing=${timing}&seed=${encodeURIComponent(seed)}`}>{marked?'Ohne Teppichmarkierung vergleichen':'Mit Teppichmarkierung vergleichen'}</button> · {marked?'Markierung aktiv':'Ohne Markierung'} · Violett: simulierter Teppich</div>}
    <section><article><Map3D overview={home||carpet} map={map} pose={f.pose} trail={frames.slice(0,i+1).map(s=>s.pose)} route={f.route}/></article>
    <aside><b style={{color:end&&error?'#ffb444':undefined}}>{end?run.collision?'Kollision erkannt':error?'Gestoppt':'Ziel erreicht':i===0&&!playing?'Startbereit':'Fahrt läuft'}</b>
    <small>Simulationszeit</small>{(f.t/1000).toFixed(2)} s
    <small>Abstand zum Ziel</small>{(100*Math.hypot(f.pose.x-goal.x,f.pose.y-goal.y)).toFixed(1)} cm
    {carpet&&end?<><small>Kante · Blockaden / Drehblockaden</small>{run.edgeStops} / {run.turnStalls}<small>Auffahrwinkel zur Senkrechten</small>{run.entries.length?run.entries[0].toFixed(1)+'°':run.onRug?'Auf dem Teppich':'Nicht befahren'}</>:<><small>Routenaktualisierungen</small>{end?run.replans:'–'}</>}
    <small>Pi-Hilfe · Testagent</small>{incident?<p>{incident.error}</p>:'Nicht angefordert'}
    {end&&<p>{error|| (carpet?run.onRug?'Ziel erreicht.':'Teppich umfahren.':home?'Raumziel erreicht.':incident?'Neu geplant und zum ursprünglichen Ziel gefahren.':run.replans?'Hindernis selbstständig umfahren.':'Direkte Route.')}</p>}</aside></section>
    <footer><button onClick={()=>{if(end)set(0);play(!playing);}}>{playing?'Pause':'▶ Abspielen'}</button><input type="range" min={0} max={frames.length-1} value={i} onChange={e=>{play(false);set(+e.target.value);}}/> {(run.elapsed/1000).toFixed(1)} s</footer>
    <nav>SIMULATION · keine Hardware <span>360° LiDAR · {profiles[timing]}</span> Seed {seed}</nav></>;
}
const params=new URLSearchParams(location.search),key=params.get('case')??'home';
const root=createRoot(document.querySelector('main')!);
root.render(<p>Simulation wird berechnet …</p>);
fetch('/simulation/'+(Object.hasOwn(titles,key)?key:'home')+'?'+params).then(async r=>{
  if(!r.ok)throw new Error('Simulation nicht verfügbar');return r.json();
}).then(run=>root.render(<Replay run={run}/>)).catch(()=>root.render(<a href="?case=home">Zurück zum Erdgeschoss</a>));
