import {useEffect,useState} from 'react';
import type {Routine} from '../server/cron.ts';
import {SettingsForm} from './settings-page.tsx';

type Info={jobs:Routine[];zone:string;provider:string;active:string};
export function CronSettings({api}:{api:<T>(path:string,body?:unknown)=>Promise<T>}){
  const [info,set]=useState<Info>(),[error,fail]=useState(''),[pending,wait]=useState(false);
  const [id,edit]=useState<string>(),[prompt,text]=useState(''),[daily,mode]=useState(false);
  const [time,clock]=useState('09:00'),[minutes,interval]=useState('60');
  const [editor,setEditor]=useState(0);
  useEffect(()=>{
    let live=true;
    const load=()=>api<Info>('cron').then(data=>{if(live)set(data);}).catch(e=>{if(live)fail(String(e));});
    if(!pending)void load();
    const timer=setInterval(()=>{if(!pending)void load();},15000);
    return ()=>{live=false;clearInterval(timer);};
  },[api,pending]);
  function draft(row?:Routine){
    setEditor(value=>value+1);
    edit(row?.id);text(row?.prompt??'');
    const plan=row?.schedule;
    mode(!!plan&&'daily' in plan);
    if(plan&&'daily' in plan)clock(plan.daily);
    if(plan&&'minutes' in plan)interval(String(plan.minutes));
  }
   async function change(body:object,reset=false,reportFailure=false){
    wait(true);fail('');
    try{set(await api<Info>('cron',body));if(reset)draft();}
     catch(e){fail(String(e));if(reportFailure)throw e;}finally{wait(false);}
  }
  const stamp=(n:number)=>new Date(n).toLocaleString(undefined,{timeZone:info?.zone});
  return <div><h3>Zeitgesteuerte Aufgaben</h3>
    {error&&<p role="alert">{error}</p>}
    {info&&<><p className="muted">Robot time: {info.zone}. New tasks start automatically. Busy or missed runs are skipped.</p>
      {info.provider!=='pi'&&<p>Configure XPLORER_CHAT=pi for real agent tasks. Current: {info.provider}</p>}
      {info.jobs.map(row=><article key={row.id} style={{overflowWrap:'anywhere'}}>
        <strong>{'daily' in row.schedule?'Daily at '+row.schedule.daily:`Every ${row.schedule.minutes} min`} · {row.enabled?'Next: '+stamp(row.next):'Paused'}</strong>
        <p>{row.prompt}</p>
        {row.last&&<p className="muted">{stamp(row.last)} · {row.id===info.active?'Running':row.result}</p>}
        <fieldset disabled={pending||row.id===info.active} style={{border:0,padding:0}}>
          <button onClick={()=>draft(row)}>Edit</button> <button onClick={()=>change({action:'toggle',id:row.id,enabled:!row.enabled})}>{row.enabled?'Pause':'Resume'}</button> <button onClick={()=>{if(confirm('Delete this cronjob?'))void change({action:'delete',id:row.id},id===row.id);}}>Delete</button>
        </fieldset><hr/>
      </article>)}
      <SettingsForm key={editor} save={async ()=>{
        if(!prompt.trim())throw Error('Bitte gib einen Auftrag für die zeitgesteuerte Aufgabe ein.');
        await change({action:'save',id,prompt,schedule:daily?{daily:time}:{minutes:Number(minutes)}},true,true);
      }}>
        <h4>{id?'Aufgabe bearbeiten':'Neue Aufgabe'}</h4>
        <label>Zeitplan <select name="schedule" value={daily?'daily':'interval'} onChange={e=>mode(e.target.value==='daily')}><option value="interval">Intervall</option><option value="daily">Täglich</option></select></label>
        {daily?<label>Uhrzeit <input name="time" type="time" required value={time} onChange={e=>clock(e.target.value)}/></label>:<label>Intervall (Minuten) <input name="minutes" type="number" min={1} max={525600} required value={minutes} onChange={e=>interval(e.target.value)}/></label>}
        <label>Auftrag <textarea name="prompt" rows={3} required maxLength={2000} value={prompt} onChange={e=>text(e.target.value)}/></label>
        {id&&<button type="button" onClick={()=>draft()}>Bearbeitung abbrechen</button>}
      </SettingsForm></>}
  </div>;
}
