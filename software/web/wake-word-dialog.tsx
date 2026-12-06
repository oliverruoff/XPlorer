import React,{useEffect,useRef,useState} from 'react';

type CaptureEvent={type:'ready'}|{type:'transcript'|'error';text:string};
type Phase='starting'|'listening'|'result';

export function WakeWordDialog({disabled,save}:{disabled:boolean;save:(word:string)=>Promise<void>}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const request=useRef<AbortController|null>(null);
  const [phase,setPhase]=useState<Phase>('starting');
  const [word,setWord]=useState('');
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  useEffect(()=>()=>request.current?.abort(),[]);

  const close=()=>{
    request.current?.abort();
    dialog.current?.close();
  };

  const capture=async()=>{
    const controller=new AbortController();
    request.current=controller;
    setPhase('starting');
    setWord('');
    setError('');
    try {
      const response=await fetch('/api/voice/capture',{method:'POST',signal:controller.signal});
      if(!response.ok) throw new Error((await response.json()).error||response.statusText);
      const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let pending='';
      let heard:string|undefined;
      while(true) {
        const {done,value}=await reader.read();
        if(done) break;
        pending+=value;
        const lines=pending.split('\n');
        pending=lines.pop()!;
        for(const line of lines) {
          const event:CaptureEvent=JSON.parse(line);
          if(controller.signal.aborted) return;
          if(event.type==='ready') setPhase('listening');
          if(event.type==='error') throw new Error(event.text);
          if(event.type==='transcript') heard=event.text.trim();
        }
      }
      if(controller.signal.aborted) return;
      if(heard===undefined) throw new Error('Voice capture was interrupted. Try again.');
      setWord(heard);
    } catch(error) {
      if(!controller.signal.aborted) setError((error as Error).message);
    } finally {
      if(!controller.signal.aborted) setPhase('result');
      controller.abort();
    }
  };

  const saveWord=async()=>{
    setSaving(true);
    setError('');
    try {
      await save(word);
      close();
    } catch(error) {
      setError((error as Error).message);
    } finally {setSaving(false);}
  };

  return <>
    <button className="define-wake-word" type="button" disabled={disabled} onClick={()=>{
      dialog.current?.showModal();
      void capture();
    }}>Define by voice</button>
    <dialog ref={dialog} className="wake-dialog" aria-labelledby="wake-dialog-title"
      onCancel={event=>{event.preventDefault();if(!saving) close();}}>
      <div className="wake-wave" data-listening={phase==='listening'} aria-hidden="true">
        <i/><i/><i/><i/><i/>
      </div>
      <h2 id="wake-dialog-title">Define by voice</h2>
      <div aria-live="polite">
        {phase==='starting'&&<p className="muted">Starting the robot microphone…</p>}
        {phase==='listening'&&<p>Say the wake word or phrase to the robot now.</p>}
        {phase==='result'&&word&&<p className="wake-result">“{word}”</p>}
        {phase==='result'&&!word&&!error&&<p>No speech detected. Try again.</p>}
      </div>
      {error&&<p className="wake-error" role="alert">{error}</p>}
      <div className="wake-dialog-actions">
        <button type="button" disabled={saving} onClick={close}>Cancel</button>
        {phase==='result'&&<button type="button" disabled={saving} onClick={()=>void capture()}>Try again</button>}
        {word&&<button type="button" className="wake-save" disabled={saving}
          onClick={()=>void saveWord()}>{saving?'Saving…':'Save wake word'}</button>}
      </div>
    </dialog>
  </>;
}
