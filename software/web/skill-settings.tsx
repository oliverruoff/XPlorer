import React,{useEffect,useState} from 'react';
import type {Skills} from '../server/skills.ts';
import {SettingsForm} from './settings-page.tsx';

type Catalog=ReturnType<Skills['list']>;
const template=`---
name: my-skill
description: When to use this skill
metadata:
  requiredEnv: []
  optionalEnv: []
---
Write instructions here.`;

export function SkillSettings({api}:{api:<T>(path:string,body?:unknown)=>Promise<T>}) {
  const [items,setItems]=useState<Catalog>([]);
  const [draft,setDraft]=useState(template);
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState('');
  const [revision,setRevision]=useState(0);
  async function load(body?:object,settingsSave=false) {
    setBusy(true);
    setStatus('');
    try {
      setItems(await api<Catalog>('skills',body));
      if(!settingsSave)setRevision(n=>n+1);
      if(body) setStatus('Skills saved. Changes apply on the next request.');
      return true;
    } catch(error) {setStatus(String(error));if(settingsSave)throw error;return false;}
    finally {setBusy(false);}
  }
  useEffect(()=>{void load();},[]);
  return <div className="skill-settings">
    <div className="actions"><button disabled={busy} onClick={()=>void load()}>Aktualisieren</button></div>
    <p className="muted">For Pi chat, voice and terminal. Review drafts before enabling. Never paste secrets into instructions.</p>
    {items.map(item=><details key={item.name} className="openai-settings">
      <summary>{item.name} · {item.enabled?'Enabled':'Disabled'}{item.builtin?' · Built in':''}</summary>
      <p>{item.description}</p>
      <details><summary>Review SKILL.md</summary><pre>{item.text}</pre></details>
      <SettingsForm key={revision} save={async (fields,form)=>{
        const env:Record<string,string>={};
        for(const key of item.keys) {
          const value=String(fields.get(key)??'').trim();
          if(fields.has('clear-'+key)) env[key]='';
          else if(value&&value!==item.url) env[key]=value;
        }
        await load({action:'save',name:item.name,enabled:fields.has('enabled'),env},true);
        for(const field of form.elements) {
          if(field instanceof HTMLInputElement&&field.type==='password')field.value='';
          if(field instanceof HTMLInputElement&&field.name.startsWith('clear-'))field.checked=false;
        }
      }}>
        <fieldset disabled={busy}>
          {!item.runner&&<p className="muted">Instructions only. Variables require a trusted Python runner installed on the robot.</p>}
          {item.name==='home-assistant'&&<p className="muted">Use a long-lived access token from your Home Assistant profile. Re-enter it when changing servers. Anyone who can talk to the robot can request actions.</p>}
          {item.keys.length===0&&<p className="muted">No environment variables required.</p>}
          {item.keys.map(key=>{
            const url=item.name==='home-assistant'&&key==='HOME_ASSISTANT_URL';
            const saved=item.configured.includes(key);
            return <div key={key}>
              <label>{key} · {item.required.includes(key)?'Required':'Optional'} · {saved?'Saved':'Not set'}
                <input type={url?'url':'password'} name={key} autoComplete="new-password" maxLength={4096} defaultValue={url?item.url:undefined}
                  placeholder={url?'http://homeassistant.local:8123':saved?'Leave blank to keep':'Enter value'}/>
              </label>
              {saved&&<label className="setting-row"><span>Clear saved value</span><input type="checkbox" name={'clear-'+key}/></label>}
            </div>;
          })}
          <label className="setting-row"><span>Enabled</span><input name="enabled" type="checkbox" defaultChecked={item.enabled}/></label>
          <div className="openai-settings-actions">
          {item.name==='home-assistant'&&item.enabled&&<button type="button" onClick={async()=>{
            setBusy(true);setStatus('Testing saved Home Assistant settings…');
            try {await api('skills/home-assistant/test',{});setStatus('Home Assistant connected.');}
            catch(error) {setStatus(String(error));}
            finally {setBusy(false);}
          }}>Test saved connection</button>}
          {!item.builtin&&<button type="button" onClick={()=>{if(confirm('Remove '+item.name+' and its variables?')) void load({action:'remove',name:item.name});}}>Remove</button>}
          </div>
        </fieldset>
      </SettingsForm>
    </details>)}
    <details className="openai-settings"><summary>Add or import skill</summary>
      <p>Write or import a SKILL.md file. List variable names in requiredEnv or optionalEnv, e.g. [API_KEY]. Enter values after adding.</p>
      <input type="file" accept=".md,text/markdown" onChange={async event=>{
        const file=event.target.files?.[0];
        if(!file) return;
        if(file.size>32000) return setStatus('File too large (32 KB max).');
        setDraft(await file.text());
      }}/>
      <textarea aria-label="Skill instructions" rows={12} value={draft} maxLength={32000} onChange={event=>setDraft(event.target.value)}/>
      <button disabled={busy} onClick={async()=>{if(await load({action:'add',text:draft})) setDraft(template);}}>Add disabled skill</button>
    </details>
    <p role="status">{status}</p>
  </div>;
}
