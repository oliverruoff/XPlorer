import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {RecoveryTranscript} from '../server/recovery.ts';

const decisions={retry:'Route erneut prüfen',left:'Links ausweichen',right:'Rechts ausweichen',stop:'Fahrt stoppen'};

export function RecoveryChat({api,connected}:{api:<T>(path:string)=>Promise<T>;connected:boolean}){
  const [transcript,setTranscript]=useState<RecoveryTranscript|null>(null);
  const log=useRef<HTMLDivElement>(null);
  const follow=useRef(true);
  useEffect(()=>{
    if(!connected)return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{
        const result=await api<{transcript:RecoveryTranscript|null}>('navigation/recovery');
        if(active)setTranscript(old=>JSON.stringify(old)===JSON.stringify(result.transcript)?old:result.transcript);
      }catch{/* Keep the last available transcript while reconnecting. */}
      if(active)timer=setTimeout(poll,1000);
    }
    void poll();
    return ()=>{active=false;clearTimeout(timer);};
  },[api,connected]);
  useLayoutEffect(()=>{
    if(log.current&&follow.current)log.current.scrollTop=log.current.scrollHeight;
  },[transcript]);
  if(!transcript)return null;
  const {source,prompt,entries,decision,error}=transcript;
  return <section className="recovery-chat" aria-label="Navigationshilfe">
    <h3>Navigationshilfe · {source==='terminal'?'Pi-Terminal':'Pi-Agent'}</h3>
    <div key={transcript.id} className="recovery-log" role="log" tabIndex={0} ref={log} onScroll={event=>{
      const box=event.currentTarget;
      follow.current=box.scrollHeight-box.scrollTop-box.clientHeight<24;
    }}>
      <details className="chat-tool"><summary>Prompt an den Agenten</summary><div className="chat-tool-details"><pre>{prompt}</pre></div></details>
      {entries.map((entry,index)=>entry.kind==='assistant'?<p key={index}><strong>Agent</strong><br/>{entry.text}</p>:
        <details key={index} className="chat-tool"><summary>{entry.kind==='tool-call'?'Aufruf':'Ergebnis'}: {entry.tool}</summary>
          <div className="chat-tool-details"><pre>{entry.text}</pre></div>
        </details>)}
      {error?<p role="status">{error}</p>:decision?<p><strong>Entscheidung:</strong> {decisions[decision]}</p>:<p>Agent prüft die Situation …</p>}
    </div>
  </section>;
}
