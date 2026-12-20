import {useEffect,useState} from 'react';
import type {MapTexture} from '../server/schema.ts';

const changed='xplorer-map-textures';
const empty:MapTexture[]=[];

export function refreshMapTextures(revision:string){
  window.dispatchEvent(new CustomEvent(changed,{detail:revision}));
}

export function textureImage(revision:string,id:string){
  return `/api/map/textures/${revision}/${id}`;
}

export function useMapTextures(revision?:string){
  const [result,setResult]=useState<{revision:string;frames:MapTexture[]}>();
  useEffect(()=>{
    if(!revision)return;
    const lifetime=new AbortController();
    let request=0;
    async function load(){
      const current=++request;
      try {
        const reply=await fetch(`/api/map/textures/${revision}`,{signal:lifetime.signal});
        if(!reply.ok)return;
        const frames:MapTexture[]=await reply.json();
        if(lifetime.signal.aborted||current!==request)return;
        setResult(old=>old&&old.revision===revision&&old.frames.length===frames.length&&
          old.frames.every((frame,i)=>frame.id===frames[i].id)?old:{revision:revision!,frames});
      } catch { /* Keep the last available list while the dashboard reconnects. */ }
    }
    const update=(event:Event)=>{if((event as CustomEvent).detail===revision)void load();};
    window.addEventListener(changed,update);
    const timer=window.setInterval(load,8000);
    void load();
    return ()=>{lifetime.abort();window.clearInterval(timer);window.removeEventListener(changed,update);};
  },[revision]);
  return result&&result.revision===revision?result.frames:empty;
}
