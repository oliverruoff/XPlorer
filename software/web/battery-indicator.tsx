import {useEffect,useRef,useState,type ReactNode,type ToggleEvent} from 'react';
import type {Robot} from '../server/robot.ts';
import type {EnergySelection} from '../server/standby.ts';
import {BatteryPower,netWatts} from './battery-power.tsx';

type Telemetry=ReturnType<Robot['state']>['telemetry'];

export function BatteryIndicator({telemetry,estimated,mode,modeLabel,positionPopover,children}:{
  telemetry:Telemetry|null;estimated:boolean;mode:EnergySelection;modeLabel?:string;
  positionPopover:(event:ToggleEvent<HTMLDivElement>)=>void;children?:ReactNode;
}){
  const raw=telemetry?.battery??null;
  const observedAt=telemetry?.observedAt??null;
  const [value,setValue]=useState(raw);
  const filtered=useRef<{at:number;percent:number}|null>(null);
  useEffect(()=>{
    if(raw===null){
      const timeout=setTimeout(()=>{filtered.current=null;setValue(null);},4000);
      return ()=>clearTimeout(timeout);
    }
    const at=observedAt??Date.now();
    const previous=filtered.current;
    if(previous&&at<=previous.at)return;
    const elapsed=previous?at-previous.at:Infinity;
    const percent=previous&&elapsed<15_000
      ?previous.percent+(raw-previous.percent)*-Math.expm1(-elapsed/8000)
      :raw;
    filtered.current={at,percent};
    setValue(old=>{
      const rounded=Math.round(percent);
      if(previous&&elapsed<15_000&&old!==null&&rounded!==0&&rounded!==100&&Math.abs(percent-old)<1.15)return old;
      return rounded;
    });
  },[raw,observedAt]);
  const minutes=telemetry?.remainingMinutes??null;
  const power=telemetry?.voltage!=null&&telemetry.current!=null?netWatts({voltage:telemetry.voltage,current:telemetry.current}):null;
  const chargingSignal=power===null?telemetry?.charging===true:power>=.005;
  const [charging,setCharging]=useState(chargingSignal);
  useEffect(()=>{
    if(chargingSignal===charging)return;
    const timeout=setTimeout(()=>setCharging(chargingSignal),2000);
    return ()=>clearTimeout(timeout);
  },[chargingSignal,charging]);
  const chargingLabel=power===null&&estimated?'Lädt vermutlich':'Lädt';
  const label=value===null?'Keine Akkudaten':`${estimated?'ca. ':''}${value} %${charging?`, ${chargingLabel}`:''}`;
  const duration=minutes===null?null:minutes===0?'< 1 min':minutes<60?`${minutes} min`:
    `${Math.floor(minutes/60)} h${minutes%60?` ${minutes%60} min`:''}`;
  const detail=charging?(power===null&&estimated?'Die Packspannung steigt im Stand.':'Der Akku lädt.'):duration?`Noch ca. ${duration}`:
    value===null?'Warte auf Akkudaten.':'Restlaufzeit noch nicht abschätzbar.';
  return <>
    <button type="button" className="header-battery" data-mode={mode} data-charging={charging}
      popoverTarget="battery-menu" aria-label={`${modeLabel?'Akku und Energiemodus':'Akku'}: ${label}${modeLabel?`, ${modeLabel}`:''}`}
      title={modeLabel?`Energiemodus: ${modeLabel}`:'Akkudetails'}>
      <span className="battery-track" aria-hidden="true"><span className="battery-fill" style={{width:`${value??0}%`}}/></span>
      <span className="battery-value" aria-hidden="true">{charging?'⚡︎ ':''}{value===null?'—':`${value}%`}</span>
    </button>
    <div id="battery-menu" className="header-popover battery-menu" popover="auto"
      role="group" aria-label={modeLabel?'Akku und Energiemodus':'Akkudetails'} onBeforeToggle={positionPopover}>
      {children}
      <div className="battery-runtime">
        {power!==null&&<BatteryPower power={power}/>}
        {power!==null&&telemetry?.charging===true&&<span>Ladekontakt bestätigt</span>}
        <span>{detail}</span>
        {telemetry?.voltage!=null&&<span>Akkuspannung: {telemetry.voltage.toLocaleString('de-DE',{minimumFractionDigits:2,maximumFractionDigits:2})} V</span>}
      </div>
    </div>
  </>;
}
