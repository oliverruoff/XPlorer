import {useEffect,useMemo,useState} from 'react';
import type {Annotation,Revision} from '../server/schema.ts';

const empty:Annotation[]=[];
// Keep the overlay out of editable annotations, exports and manual motor-boost zones.
export function useCarpets(map:Revision|null|undefined,api:<T>(path:string)=>Promise<T>,connected:boolean){
  const id=map?.id;
  const [snapshot,set]=useState<{id:string;areas:Annotation[]}>();
  useEffect(()=>{
    if(!id||!connected)return;
    let stopped=false,timer:number|undefined;
    const refresh=async()=>{
      try{
        const areas=await api<Annotation[]>('floor-learning/'+id);
        if(!stopped)set(old=>old?.id===id&&JSON.stringify(old.areas)===JSON.stringify(areas)?old:{id,areas});
      }catch{ /* Temporary connection loss: retain the last overlay for this revision. */ }
      if(!stopped)timer=window.setTimeout(refresh,5000);
    };
    void refresh();
    return ()=>{stopped=true;window.clearTimeout(timer);};
  },[id,api,connected]);
  const areas=snapshot&&snapshot.id===id?snapshot.areas:empty;
  const display=useMemo(()=>map&&areas.length?{...map,annotations:[...map.annotations,...areas]}:map,[map,areas]);
  return {areas,display};
}
export function CarpetKey({count}:{count:number}){
  return count?<small title="Geschätzte Stellen, keine gemessenen Teppichumrisse"><span style={{color:'var(--map-learned)'}}>◆</span> Gelernte Teppichstellen: {count} · geschätzt</small>:null;
}
