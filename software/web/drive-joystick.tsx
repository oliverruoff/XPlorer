import {useCallback,useLayoutEffect,useRef,useState,type PointerEvent} from 'react';
import {driveSpeedOptions,type DriveSpeed} from '../drive-speed.ts';

const labels={slow:'Langsam',normal:'Normal',fast:'Schnell'};
export function DriveJoystick({send}:{send:(linear:number,angular:number,speed:DriveSpeed)=>void}){
  const [speed,setSpeed]=useState<DriveSpeed>('slow');
  const active=useRef<{id:number;x:number;y:number;timer:ReturnType<typeof setInterval>}|null>(null);
  const [offset,setOffset]=useState({x:0,y:0});
  const stop=useCallback(()=>{
    if(!active.current)return;
    clearInterval(active.current.timer);
    active.current=null;
    send(0,0,speed);
    setOffset({x:0,y:0});
  },[send,speed]);
  useLayoutEffect(()=>{
    const hide=()=>{if(document.hidden)stop();};
    window.addEventListener('blur',stop);
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      window.removeEventListener('blur',stop);
      document.removeEventListener('visibilitychange',hide);
      stop();
    };
  },[stop]);
  function release(event:PointerEvent){
    if(active.current?.id===event.pointerId)stop();
  }
  function move(event:PointerEvent){
    const stick=active.current;
    if(!stick||event.pointerId!==stick.id)return;
    if(!(event.buttons&1))return stop();
    const dx=event.clientX-stick.x,dy=event.clientY-stick.y;
    const scale=62/Math.max(62,Math.hypot(dx,dy));
    const x=dx*scale,y=dy*scale;
    setOffset({x,y});
    // Independent dead zones keep a straight drag straight and a pivot stationary.
    const axis=(v:number)=>Math.sign(v)*Math.max(0,Math.abs(v)-6)/56;
    command.current=[-.12*axis(y),-.55*axis(x)];
  }
  const command=useRef<[number,number]>([0,0]);
  return <div className="stick-panel">
    <div className="stick-row">
    <div className="stick-track">
      <div className="stick-grip" role="group" aria-label="Fahrjoystick"
        style={{transform:`translate(${offset.x}px,${offset.y}px)`}}
        onPointerDown={event=>{
          if(event.button!==0||active.current||!event.isPrimary)return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          command.current=[0,0];
          active.current={id:event.pointerId,x:event.clientX,y:event.clientY,
            timer:setInterval(()=>send(...command.current,speed),75)};
        }}
        onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
        onContextMenu={event=>event.preventDefault()}/>
    </div>
    <div className="stick-speed" role="group" aria-label="Joystick-Geschwindigkeit">
      {driveSpeedOptions.map(option=><button key={option} type="button" aria-pressed={option===speed}
        onClick={()=>{stop();setSpeed(option);}}>{labels[option]}</button>)}
    </div>
    </div>
    Mitte ziehen zum Fahren · Loslassen zum Stoppen
  </div>;
}
