import {useMemo,useState} from 'react';
import {dockStart} from '../docking.ts';
import {dockSegmentFree} from '../server/planning.ts';
import type {Pose,Revision} from '../server/schema.ts';
import {cropMap,MapCanvas,type MapPoint} from './map-canvas.tsx';

const spans=[2.5,1.8,1.25,.95,.8];

export function DockApproachEditor({map,tip,theme,onAim}:{map:Revision;tip:Pose;theme:string|null;onAim?:(tail:MapPoint)=>void}){
  const [zoom,setZoom]=useState(2);
  const {grid}=map;
  const {x,y}=tip;
  const detail=useMemo(()=>{
    const size=Math.ceil(spans[zoom]/grid.resolution)+1;
    return cropMap(grid,{x,y},size,size);
  },[grid,x,y,zoom]);
  const blocked=!dockSegmentFree(map,dockStart(tip),tip);
  return <section className="dock-approach-editor" aria-label="Anfahrpfeil einstellen">
    <figure>
      <MapCanvas grid={detail} theme={theme} annotations={map.annotations.filter(entry=>entry.kind==='keep-out')}
        dockArrow={tip} dockBlocked={blocked} onPaint={onAim}/>
      <nav aria-label="Zoom für Anfahrpfeil">
        <button type="button" aria-label="Verkleinern" disabled={zoom===0} onClick={()=>setZoom(zoom-1)}>−</button>
        <button type="button" aria-label="Vergrößern" disabled={zoom===spans.length-1} onClick={()=>setZoom(zoom+1)}>+</button>
      </nav>
    </figure>
    <small role="status">{blocked?
      'Die markierte Fahrfläche ist nicht vollständig frei. Station speichern ist möglich; für die Ladefahrt braucht auch der Roboter neben dem Pfeil Platz. Wände, No-Go-Zonen und unbekannte Flächen zählen mit.':
      'Der schattierte Bereich zeigt die 26 cm breite Fahrfläche.'}</small>
  </section>;
}
