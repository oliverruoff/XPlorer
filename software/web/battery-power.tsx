import type {PowerSample} from '../server/hardware.ts';

// The shunt reports positive current out of the pack.
export const netWatts=({voltage,current}:Pick<PowerSample,'voltage'|'current'>)=>-voltage*current;
const watts=new Intl.NumberFormat('de-DE',{minimumFractionDigits:2,maximumFractionDigits:2,signDisplay:'exceptZero'});

export function BatteryPower({power}:{power:number}) {
  const direction=Math.abs(power)<.005?'idle':power>0?'in':'out';
  return <strong className={`battery-power power-${direction}`}>
    {watts.format(power)} W · {direction==='in'?'Laden':direction==='out'?'Entladen':'Ausgeglichen'}
  </strong>;
}
