import {useEffect,useState} from 'react';
import type {Overlay} from '../server/changes.ts';

export const layers={recent:['#f59e0b','Neu'],moving:['#f43f5e','Vermutlich bewegt'],stable:['#a855f7','Stabil'],cleared:['#06b6d4','Wieder frei']} as const;
export const keys=Object.keys(layers) as (keyof typeof layers)[];
export function LiveKey(){return <small style={{display:'flex',gap:10,flexWrap:'wrap'}}>{keys.map(k=><span key={k}><b style={{color:layers[k][0]}}>●</b> {layers[k][1]}</span>)}</small>;}
export function useOverlay(api:<T>(path:string)=>Promise<T>,revision?:string){
  const [layer,set]=useState<Overlay|null>(null);
  useEffect(()=>{
    set(null);
    if(!revision)return;
    let live=true,timer:ReturnType<typeof setTimeout>,expiry:ReturnType<typeof setTimeout>;
    async function poll(){
      const data=await api<Overlay|null>('map/overlay').catch(()=>null);
      if(!live)return;
      clearTimeout(expiry);set(data);
      expiry=setTimeout(()=>set(null),1500);
      timer=setTimeout(poll,300);
    }
    void poll();
    return ()=>{live=false;clearTimeout(timer);clearTimeout(expiry);};
  },[api,revision]);
  return layer&&layer.revision===revision?layer:null;
}
