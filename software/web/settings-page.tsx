import {createContext,useContext,useLayoutEffect,useRef,useState,type ReactNode} from 'react';

type Entry={
  form:HTMLFormElement;
  changed:()=>boolean;
  save:()=>Promise<void>;
};
const SettingsContext=createContext<((entry:Entry)=>()=>void)|null>(null);

export function SettingsPage({children,connected}:{children:ReactNode;connected:boolean}) {
  const entries=useRef(new Set<Entry>());
  const [dirty,setDirty]=useState(false);
  const [saving,setSaving]=useState(false);
  const [status,setStatus]=useState('');
  const [failed,setFailed]=useState(false);
  const check=()=>setDirty([...entries.current].some(entry=>entry.changed()));
  const register=useRef((entry:Entry)=>{
    entries.current.add(entry);
    check();
    return ()=>{entries.current.delete(entry);check();};
  }).current;
  async function save(){
    const changed=[...entries.current].filter(entry=>entry.changed());
    for(const {form} of changed){
      if(form.checkValidity())continue;
      for(let parent=form.parentElement;parent;parent=parent.parentElement) {
        if(parent instanceof HTMLDetailsElement)parent.open=true;
      }
      form.reportValidity();
      return;
    }
    setSaving(true);
    setFailed(false);
    setStatus('');
    try {
      for(const entry of changed) await entry.save();
      setStatus('Einstellungen gespeichert.');
    } catch(error) {
      setFailed(true);
      setStatus(`Speichern fehlgeschlagen: ${(error as Error).message}`);
    } finally {
      setSaving(false);
      check();
    }
  }
  return <SettingsContext.Provider value={register}>
    <div className="settings-page" onChange={()=>{setStatus('');check();}}>
      <header className="settings-header">
        <div><h1>Einstellungen</h1><p className="muted" role={failed?'alert':'status'}>{status||(dirty?'Ungespeicherte Änderungen':'Alle Einstellungen sind gespeichert.')}</p></div>
        <button type="button" className="settings-save" disabled={!connected||!dirty||saving} onClick={()=>void save()}>
          {saving?'Speichert …':'Änderungen speichern'}
        </button>
      </header>
      <div inert={saving}>{children}</div>
    </div>
  </SettingsContext.Provider>;
}

export function SettingsGroup({title,description,children}:{title:string;description:string;children:ReactNode}) {
  return <details className="settings-group">
    <summary><span><strong>{title}</strong><small>{description}</small></span></summary>
    <div className="settings-group-content">{children}</div>
  </details>;
}

const signature=(fields:FormData)=>JSON.stringify([...fields.entries()]);

// Temporary UI locks must not make an otherwise unchanged form look edited.
function values(form:HTMLFormElement) {
  const fields=new FormData();
  for(const field of form.elements) {
    if(field instanceof HTMLInputElement) {
      if(!field.name||(['checkbox','radio'].includes(field.type)&&!field.checked))continue;
      fields.append(field.name,field.value);
    } else if((field instanceof HTMLSelectElement||field instanceof HTMLTextAreaElement)&&field.name) {
      fields.append(field.name,field.value);
    }
  }
  return fields;
}

export function SettingsForm({children,save,className}:{children:ReactNode;
  save:(fields:FormData,form:HTMLFormElement)=>Promise<unknown>;className?:string}) {
  const register=useContext(SettingsContext);
  const ref=useRef<HTMLFormElement>(null);
  const action=useRef(save);
  action.current=save;
  useLayoutEffect(()=>{
    const form=ref.current;
    if(!form||!register)return;
    let saved=signature(values(form));
    return register({
      form,
      changed:()=>signature(values(form))!==saved,
      save:async()=>{
        await action.current(values(form),form);
        saved=signature(values(form));
      }
    });
  },[register]);
  return <form ref={ref} className={className} onSubmit={event=>event.preventDefault()}>{children}</form>;
}
