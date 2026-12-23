import {useCallback,useEffect,useId,useRef,useState} from 'react';
import {driveSpeedOptions,type DriveSpeed} from '../drive-speed.ts';

const directions={
  up:{label:'Forward',shortcut:'W',linear:.12,angular:0},
  left:{label:'Left',shortcut:'A',linear:0,angular:.55},
  down:{label:'Reverse',shortcut:'S',linear:-.1,angular:0},
  right:{label:'Right',shortcut:'D',linear:0,angular:-.55}
};
type Direction=keyof typeof directions;
const keyboard:Record<string,Direction|undefined>={
  ArrowUp:'up',ArrowLeft:'left',ArrowDown:'down',ArrowRight:'right',
  w:'up',a:'left',s:'down',d:'right'
};

export function DriveKeypad({enabled,status,speed,changeSpeed,start,stop,mapping,simulated,extraSlow,keyboardWhenHidden=false}:{
  keyboardWhenHidden?:boolean;
  enabled:boolean;status:string;speed?:DriveSpeed;changeSpeed?:(speed:DriveSpeed)=>void;
  start:(linear:number,angular:number)=>void;stop:()=>void;
  mapping?:boolean;simulated?:boolean;
  extraSlow?:{active:boolean;select:()=>void};
}) {
  const statusId=useId();
  const panel=useRef<HTMLDivElement>(null);
  const held=useRef(new Map<string,Direction>());
  const [pressed,setPressed]=useState<ReadonlySet<Direction>>(new Set());

  const update=useCallback(()=>{
    const active=new Set(held.current.values());
    setPressed(active);
    if(!enabled) return;
    const linear=(active.has('up')&&!active.has('down'))?directions.up.linear:
      (active.has('down')&&!active.has('up'))?directions.down.linear:0;
    const angular=Number(active.has('left'))-Number(active.has('right'));
    if(linear||angular) start(linear,angular*directions.left.angular);
    else stop();
  },[enabled,start,stop]);

  const release=useCallback((input?:string)=>{
    if(!held.current.size) return;
    if(input===undefined) held.current.clear();
    else if(!held.current.delete(input)) return;
    update();
  },[update]);

  const press=useCallback((direction:Direction,input:string)=>{
    if(!enabled||held.current.has(input)) return;
    held.current.set(input,direction);
    update();
  },[enabled,update]);

  useEffect(()=>{
    if(!enabled) return;
    const visible=()=>keyboardWhenHidden||Boolean(panel.current?.getClientRects().length);
    const down=(event:KeyboardEvent)=>{
      const key=event.key.length===1?event.key.toLowerCase():event.key;
      const direction=keyboard[key];
      if(!direction||!Object.hasOwn(keyboard,key)||!visible()||event.defaultPrevented||event.isComposing||
        event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||
        (event.target instanceof HTMLElement&&event.target.closest('input,textarea,select,[contenteditable],dialog,details[open]'))) return;
      event.preventDefault();
      if(!event.repeat) press(direction,'key:'+key);
    };
    const up=(event:KeyboardEvent)=>release('key:'+(event.key.length===1?event.key.toLowerCase():event.key));
    const blur=()=>release();
    const hidden=()=>{if(document.hidden) release();};
    window.addEventListener('keydown',down);
    window.addEventListener('keyup',up);
    window.addEventListener('blur',blur);
    document.addEventListener('visibilitychange',hidden);
    return ()=>{
      release();
      window.removeEventListener('keydown',down);
      window.removeEventListener('keyup',up);
      window.removeEventListener('blur',blur);
      document.removeEventListener('visibilitychange',hidden);
    };
  },[enabled,press,release,keyboardWhenHidden]);

  return <div ref={panel} className="camera-keypad">
    <div className="drive-key-grid" role="group" aria-label={mapping?(simulated?'Fahrsteuerung der Simulation':'Fahrsteuerung für die Kartenaufnahme'):'Drive controls'} aria-describedby={statusId}>
      {(Object.keys(directions) as Direction[]).map(direction=>{
        const {label,shortcut}=directions[direction];
        return <button key={direction} type="button" className={'drive-key drive-key-'+direction}
          aria-label={mapping?{up:'Vorwärts',left:'Links',down:'Rückwärts',right:'Rechts'}[direction]:label}
          aria-keyshortcuts={shortcut+' Arrow'+direction[0].toUpperCase()+direction.slice(1)}
          data-pressed={pressed.has(direction)} disabled={!enabled}
          onPointerDown={event=>{
            if(event.button!==0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            press(direction,'pointer:'+event.pointerId);
          }}
          onPointerUp={event=>release('pointer:'+event.pointerId)}
          onPointerCancel={event=>release('pointer:'+event.pointerId)}
          onLostPointerCapture={event=>release('pointer:'+event.pointerId)}
          onKeyDown={event=>{
            if(event.key!==' '&&event.key!=='Enter') return;
            event.preventDefault();
            if(!event.repeat) press(direction,'button:'+direction+':'+event.key);
          }}
          onKeyUp={event=>release('button:'+direction+':'+event.key)}
          onBlur={()=>{
            release('button:'+direction+': ');
            release('button:'+direction+':Enter');
          }}>
          <span aria-hidden="true"/>
        </button>;
      })}
      {speed&&changeSpeed&&<div className={'drive-speed-selector'+(extraSlow?' drive-speed-extra-slow':'')} role="group" aria-label={mapping?'Fahrgeschwindigkeit':'Drive speed'}>
        {(mapping?(['normal','slow'] as const):driveSpeedOptions).map(option=><button key={option} type="button" aria-pressed={!extraSlow?.active&&speed===option}
          onClick={()=>{if(option!==speed||extraSlow?.active){release();changeSpeed(option);}}}>
          {mapping&&option==='slow'?'Langsam':option[0].toUpperCase()+option.slice(1)}
        </button>)}
        {extraSlow&&<button type="button" aria-pressed={extraSlow.active} onClick={()=>{release();extraSlow.select();}}>Extra langsam</button>}
      </div>}
    </div>
    <p id={statusId} className="drive-key-status">{enabled?(mapping?'WASD / Pfeiltasten':'WASD / arrows'):status}</p>
  </div>;
}
