import {readFileSync,writeFileSync} from 'node:fs';
import {z} from 'zod';

export const idleSettings=z.object({
  enabled:z.boolean(),standby:z.int().min(1).max(1439),deep:z.int().min(2).max(1440)
}).refine(v=>v.deep>v.standby,'Tiefstandby muss später als Standby beginnen.');
export type IdleSettings=z.infer<typeof idleSettings>;
export type EnergyMode='active'|'standby'|'deep';
export const defaults:IdleSettings={enabled:true,standby:2,deep:10};

export class Standby {
  mode:EnergyMode='active';
  since=performance.now();
  settings:IdleSettings;
  private change:(mode:EnergyMode)=>void;
  constructor(settings:IdleSettings,change:(mode:EnergyMode)=>void){
    this.settings=settings;
    this.change=change;
  }
  set(mode:EnergyMode,now=performance.now()){
    this.since=now-(mode==='standby'?this.settings.standby:mode==='deep'?this.settings.deep:0)*60000;
    this.transition(mode);
  }
  private transition(mode:EnergyMode){
    if(this.mode===mode)return;
    this.mode=mode;
    this.change(mode);
  }
  tick(busy:boolean,now=performance.now()){
    if(busy)return this.set('active',now);
    if(!this.settings.enabled)return;
    const minutes=(now-this.since)/60000;
    if(minutes>=this.settings.deep)this.transition('deep');
    else if(minutes>=this.settings.standby)this.transition('standby');
  }
}

// Only the Pi service is granted access to this single frequency limit.
export function cpuLimit(enabled:boolean){
  const file='/sys/devices/system/cpu/cpufreq/policy0/scaling_max_freq';
  const maximum=enabled?Number(readFileSync(file,'utf8')):0;
  return (mode:EnergyMode)=>{
    if(!maximum)return;
    const cap=Math.min(maximum,mode==='deep'?600000:mode==='standby'?900000:maximum);
    writeFileSync(file,`${cap}\n`);
    return cap/1000;
  };
}
