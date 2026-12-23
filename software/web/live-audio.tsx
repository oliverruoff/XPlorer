import {useEffect,useRef,useState} from 'react';
import captureUrl from './live-audio-capture.js?url&no-inline';

type Direction = 'listen' | 'talk';
type Channel = {context:AudioContext;ready:boolean;stream?:MediaStream;capture?:AudioWorkletNode;next:number};
const labels={listen:'Roboter live hören',talk:'Über den Roboter sprechen'};
const secureMessage='Zum Sprechen das Cockpit über vertrauenswürdiges HTTPS oder localhost öffnen.';

export function LiveAudio({disabled,report}:{disabled:boolean;report:(message:string)=>void}) {
  const channels=useRef(new Map<Direction,Channel>()).current;
  const connection=useRef<WebSocket|null>(null);
  const idleClose=useRef<number|undefined>(undefined);
  const [active,setActive]=useState<Direction[]>([]);

  function closeConnection() {
    window.clearTimeout(idleClose.current);
    const socket=connection.current;
    connection.current=null;
    socket?.close();
  }

  function stop(direction:Direction) {
    const channel=channels.get(direction);
    if(!channel) return;
    channels.delete(direction);
    channel.capture?.port.close();
    channel.stream?.getTracks().forEach(track=>track.stop());
    void channel.context.close().catch(()=>{});
    const socket=connection.current;
    if(channel.ready&&socket?.readyState===WebSocket.OPEN) socket.send(`-${direction}`);
    if(socket&&![...channels.values()].some(other=>other.ready)) {
      window.clearTimeout(idleClose.current);
      // Reuse the connection for a quick off/on without racing the server's cleanup.
      idleClose.current=window.setTimeout(closeConnection,400);
    }
    setActive([...channels.keys()]);
  }

  function stopAll() {
    closeConnection();
    stop('listen');
    stop('talk');
  }

  useEffect(()=>{
    window.addEventListener('pagehide',stopAll);
    return ()=>{
      window.removeEventListener('pagehide',stopAll);
      stopAll();
    };
  },[]);
  useEffect(()=>{if(disabled)stopAll();},[disabled]);

  function connect(direction:Direction) {
    window.clearTimeout(idleClose.current);
    if(connection.current) {
      if(connection.current.readyState===WebSocket.OPEN) connection.current.send(`+${direction}`);
      return;
    }
    const url=new URL('/api/live-audio',location.href);
    url.protocol=location.protocol==='https:'?'wss:':'ws:';
    const socket=new WebSocket(url);
    connection.current=socket;
    socket.binaryType='arraybuffer';
    socket.onopen=()=>{
      if(connection.current!==socket)return;
      for(const [key,channel] of channels) if(channel.ready)socket.send(`+${key}`);
    };
    socket.onclose=()=>{
      if(connection.current!==socket)return;
      connection.current=null;
      stopAll();
      report('Live-Audio: Die Verbindung zum Roboter wurde getrennt oder abgelehnt.');
    };
    socket.onmessage=({data})=>{
      if(connection.current!==socket)return;
      if(typeof data==='string') {stopAll();report(data);return;}
      const channel=channels.get('listen');
      if(!channel?.ready||data.byteLength%2)return;
      const {context}=channel;
      if(context.state!=='running')return;
      const now=context.currentTime;
      if(channel.next>now+.18)return;
      const pcm=new DataView(data);
      const audio=context.createBuffer(1,pcm.byteLength/2,16000);
      const samples=audio.getChannelData(0);
      for(let index=0;index<samples.length;index++) samples[index]=pcm.getInt16(index*2,true)/32768;
      const source=context.createBufferSource();
      source.buffer=audio;
      source.connect(context.destination);
      if(channel.next<now)channel.next=now+.04;
      source.start(channel.next);
      channel.next+=audio.duration;
    };
  }

  async function toggle(direction:Direction) {
    if(channels.has(direction)){stop(direction);return;}
    const talk=direction==='talk';
    if(talk&&!window.isSecureContext){report(secureMessage);return;}
    let channel:Channel|undefined;
    try {
      const context=talk?new AudioContext({sampleRate:16000}):new AudioContext();
      channel={context,ready:false,next:0};
      channels.set(direction,channel);
      setActive([...channels.keys()]);
      const resumed=context.resume();
      if(talk) {
        const microphone=navigator.mediaDevices.getUserMedia({video:false,audio:{
          channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true
        }});
        // Release a permission prompt that finishes after the user switches the mic back off.
        void microphone.then(stream=>{
          if(channels.get(direction)===channel&&channel)channel.stream=stream;
          else stream.getTracks().forEach(track=>track.stop());
        },()=>{});
        const [stream]=await Promise.all([microphone,resumed]);
        if(channels.get(direction)!==channel)return;
        await context.audioWorklet.addModule(captureUrl);
        if(channels.get(direction)!==channel)return;
        const capture=new AudioWorkletNode(context,'live-audio-capture');
        channel.capture=capture;
        capture.port.onmessage=({data})=>{
          const socket=connection.current;
          if(channels.get(direction)===channel&&socket?.readyState===WebSocket.OPEN&&socket.bufferedAmount<1920)
            socket.send(data);
        };
        context.createMediaStreamSource(stream).connect(capture);
        // The worklet outputs silence; connecting it keeps its processing active.
        capture.connect(context.destination);
        for(const track of stream.getAudioTracks())track.addEventListener('ended',()=>{
          if(channels.get(direction)===channel){stop(direction);report('Das Mikrofon wurde getrennt.');}
        });
      } else await resumed;
      if(channels.get(direction)!==channel)return;
      channel.ready=true;
      connect(direction);
    } catch {
      if(channel&&channels.get(direction)!==channel)return;
      stop(direction);
      report(talk?'Mikrofon konnte nicht gestartet werden. Prüfe die Browserfreigabe.':'Audiowiedergabe konnte nicht gestartet werden.');
    }
  }

  return <>{(['listen','talk'] as const).map(direction=><button type="button" key={direction}
    className="icon-button live-audio-toggle" disabled={disabled} aria-label={labels[direction]}
    aria-pressed={active.includes(direction)}
    title={direction==='talk'&&!window.isSecureContext?secureMessage:labels[direction]}
    onClick={()=>void toggle(direction)}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {direction==='listen'?<path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/>:
        <><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6"/></>}
    </svg>
  </button>)}</>;
}
