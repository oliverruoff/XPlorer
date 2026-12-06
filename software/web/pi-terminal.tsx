import React,{useEffect,useRef,useState} from 'react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

export function PiTerminal() {
  const host=useRef<HTMLDivElement>(null);
  const [attempt,setAttempt]=useState(0);
  const [status,setStatus]=useState('');
  const [expanded,setExpanded]=useState(false);

  useEffect(()=>{
    if(!attempt||!host.current) return;
    const element=host.current;
    const terminal=new Terminal({cursorBlink:true,scrollback:2000,convertEol:false,fontSize:14,lineHeight:1.3,theme:{background:'#181818',foreground:'#efefed',cursor:'#efefed'}});
    const fit=new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element);
    fit.fit();
    const url=new URL('/api/pi-terminal',location.href);
    url.protocol=location.protocol==='https:'?'wss:':'ws:';
    const socket=new WebSocket(url);
    const send=(message:object)=>{
      if(socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    const resize=()=>send({type:'resize',cols:terminal.cols,rows:terminal.rows});
    const observer=new ResizeObserver(()=>{if(element.clientWidth>0&&element.clientHeight>0) {fit.fit();resize();}});
    observer.observe(element);
    const input=terminal.onData(data=>send({type:'input',data}));
    socket.onopen=()=>{setStatus('');resize();terminal.focus();};
    socket.onmessage=event=>terminal.write(event.data);
    socket.onclose=event=>setStatus(event.reason||(event.code===1006?'Could not connect to Pi from this device.':'Pi session ended.'));
    return ()=>{
      observer.disconnect();
      input.dispose();
      socket.onclose=null;
      socket.onmessage=null;
      socket.close();
      terminal.dispose();
    };
  },[attempt]);

  return <section className={expanded?'terminal-panel terminal-expanded':'terminal-panel'}><h2>Pi terminal</h2>
    <div className="actions">
      <button onClick={()=>{setStatus('Connecting…');setAttempt(value=>value+1);}}>{attempt?'Reconnect':'Open Pi'}</button>
      {attempt>0&&<button onClick={()=>{setAttempt(0);setStatus('Session closed.');}}>Close session</button>}
      <button aria-pressed={expanded} onClick={()=>setExpanded(value=>!value)}>{expanded?'Restore size':'Expand terminal'}</button>
    </div>
    {status&&<p role="status">{status}</p>}
    <div className="pi-terminal" ref={host} hidden={!attempt}/>
  </section>;
}
