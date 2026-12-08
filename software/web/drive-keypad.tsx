import {useCallback,useEffect,useRef,useState} from 'react';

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

export function DriveKeypad({enabled,locked,bench,start,stop}:{
  enabled:boolean;locked:boolean;bench?:boolean;start:(linear:number,angular:number)=>void;stop:()=>void;
}) {
  const panel=useRef<HTMLDivElement>(null);
  const held=useRef(new Map<string,Direction>());
  const [pressed,setPressed]=useState<ReadonlySet<Direction>>(new Set());
  const interactive=enabled||locked;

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
    if(!interactive||held.current.has(input)) return;
    held.current.set(input,direction);
    update();
  },[interactive,update]);

  useEffect(()=>{
    if(!interactive) return;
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
  },[interactive,press,release]);

  return <div ref={panel} className="camera-keypad">
    <div className="drive-key-grid" role="group" aria-label="Drive controls" aria-describedby="camera-drive-status">
      {(Object.keys(directions) as Direction[]).map(direction=>{
        const {label,shortcut}=directions[direction];
        return <button key={direction} type="button" className={'drive-key drive-key-'+direction}
          aria-label={label} aria-keyshortcuts={shortcut+' Arrow'+direction[0].toUpperCase()+direction.slice(1)}
          data-pressed={pressed.has(direction)} disabled={!interactive}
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
    </div>
    <p id="camera-drive-status">{bench?(enabled?'Left motor test · WASD / arrows':'Left motor test unavailable'):
      locked?'Preview only · motors locked':enabled?'WASD / arrows':'Drive controls unavailable'}</p>
  </div>;
}
