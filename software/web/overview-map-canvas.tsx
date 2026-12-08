import {useEffect,useRef,useState,type ComponentProps} from 'react';
import {MapCanvas} from './map-canvas.tsx';

export type MapMode='pan'|'navigate';
type View={zoom:number;x:number;y:number};
const fitted:View={zoom:1,x:0,y:0};
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));

function constrain(node:HTMLDivElement,view:View):View {
  const canvas=node.querySelector('canvas');
  if(!canvas) return fitted;
  const xLimit=canvas.offsetWidth*(view.zoom-1)/2;
  const yLimit=canvas.offsetHeight*(view.zoom-1)/2;
  const x=clamp(view.x,-xLimit,xLimit),y=clamp(view.y,-yLimit,yLimit);
  return x===view.x&&y===view.y?view:{...view,x,y};
}

export function OverviewMapCanvas({mode,setMode,onPoint,...map}:Omit<ComponentProps<typeof MapCanvas>,'view'|'fit'>&{
  mode:MapMode;setMode:(mode:MapMode)=>void;
}) {
  const viewport=useRef<HTMLDivElement>(null);
  const drag=useRef<{id:number;x:number;y:number}|null>(null);
  const [view,setView]=useState(fitted);
  const [dragging,setDragging]=useState(false);

  useEffect(()=>{
    const node=viewport.current!;
    const zoom=(event:WheelEvent)=>{
      if(!event.deltaY) return;
      event.preventDefault();
      const bounds=node.getBoundingClientRect();
      const x=event.clientX-bounds.left-bounds.width/2;
      const y=event.clientY-bounds.top-bounds.height/2;
      const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?bounds.height:1);
      setView(current=>{
        const zoom=clamp(current.zoom*Math.exp(-delta*.002),1,6);
        if(zoom===current.zoom) return current;
        const ratio=zoom/current.zoom;
        return constrain(node,{zoom,x:x-(x-current.x)*ratio,y:y-(y-current.y)*ratio});
      });
    };
    const resize=new ResizeObserver(()=>setView(current=>constrain(node,current)));
    resize.observe(node);
    node.addEventListener('wheel',zoom,{passive:false});
    return ()=>{
      resize.disconnect();
      node.removeEventListener('wheel',zoom);
    };
  },[]);

  return <div className="overview-map-viewport">
    <div ref={viewport} className="overview-map-canvas" data-mode={mode} data-dragging={dragging}
      onPointerDown={event=>{
        if(mode!=='pan'||view.zoom===1||event.button!==0||drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};
        setDragging(true);
      }}
      onPointerMove={event=>{
        const previous=drag.current;
        if(!previous||event.pointerId!==previous.id) return;
        const dx=event.clientX-previous.x,dy=event.clientY-previous.y;
        drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};
        const node=event.currentTarget;
        setView(current=>constrain(node,{...current,x:current.x+dx,y:current.y+dy}));
      }}
      onLostPointerCapture={event=>{
        if(drag.current?.id!==event.pointerId) return;
        drag.current=null;
        setDragging(false);
      }}>
      <MapCanvas {...map} fit view={view} onPoint={mode==='navigate'?onPoint:undefined}/>
    </div>
    <div className="overview-map-tools" role="group" aria-label="Kartenmodus">
      <button type="button" aria-pressed={mode==='pan'} title="Karte verschieben" onClick={()=>setMode('pan')}>Verschieben</button>
      <button type="button" aria-pressed={mode==='navigate'} title="Navigationsziel setzen" onClick={()=>setMode('navigate')}>Navigation</button>
      {view.zoom>1&&<button type="button" title="Zoom und Position zurücksetzen" onClick={()=>setView(fitted)}>Zurücksetzen</button>}
    </div>
  </div>;
}
