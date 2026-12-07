import {useCallback,useEffect,useRef,useState} from 'react';

const directions={
  up:{label:'Forward',shortcut:'W',linear:.06,angular:-.55},
  left:{label:'Left',shortcut:'A',linear:-.06,angular:.55},
  down:{label:'Reverse',shortcut:'S',linear:-.06,angular:.55},
  right:{label:'Right',shortcut:'D',linear:.06,angular:-.55}
};
type Direction=keyof typeof directions;
const keyboard:Record<string,Direction|undefined>={
  ArrowUp:'up',ArrowLeft:'left',ArrowDown:'down',ArrowRight:'right',
  w:'up',a:'left',s:'down',d:'right'
};

export function DriveKeypad({enabled,locked,start,stop}:{
  enabled:boolean;locked:boolean;start:(linear:number,angular:number)=>void;stop:()=>void;
}) {
  const panel=useRef<HTMLDivElement>(null);
  const held=useRef<string|null>(null);
  const [pressed,setPressed]=useState<Direction|null>(null);

  const release=useCallback((input?:string)=>{
    if(!held.current||(input&&held.current!==input)) return;
    held.current=null;
    setPressed(null);
    stop();
  },[stop]);

  const press=useCallback((direction:Direction,input:string)=>{
    if(!enabled||held.current===input) return;
    held.current=input;
    setPressed(direction);
    const {linear,angular}=directions[direction];
    start(linear,angular);
  },[enabled,start]);

  useEffect(()=>{
    if(!enabled) return;
    const visible=()=>Boolean(panel.current?.getClientRects().length);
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
  },[enabled,press,release]);

  return <div ref={panel} className="camera-keypad">
    <div className="drive-key-grid" role="group" aria-label="Drive controls" aria-describedby="camera-drive-status">
      {(Object.keys(directions) as Direction[]).map(direction=>{
        const {label,shortcut}=directions[direction];
        return <button key={direction} type="button" className={'drive-key drive-key-'+direction}
          aria-label={label} aria-keyshortcuts={shortcut+' Arrow'+direction[0].toUpperCase()+direction.slice(1)}
          data-pressed={pressed===direction} disabled={!enabled}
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
            if(!event.repeat) press(direction,'button:'+event.key);
          }}
          onKeyUp={event=>release('button:'+event.key)}
          onBlur={()=>{if(held.current?.startsWith('button:')) release();}}>
          <span aria-hidden="true"/>
        </button>;
      })}
    </div>
    <p id="camera-drive-status">{locked?'Hardware drive locked':enabled?'Left wheel simulation · WASD / arrows':'Drive controls unavailable'}</p>
  </div>;
}
