import {readFileSync,writeFileSync} from 'node:fs';
import {z} from 'zod';

export const idleSettings=z.object({
  enabled:z.boolean(),standby:z.int().min(1).max(1439),deep:z.int().min(1).max(1440),
  lidarSeconds:z.union([z.literal(0),z.int().min(30).max(3600)]).default(60),
  autoLidar:z.boolean().default(true),autoStandby:z.boolean().default(true),autoDeep:z.boolean().default(true)
}).refine(v=>!v.enabled||!v.autoStandby||!v.autoDeep||v.deep>v.standby,'Tiefstandby muss später als Standby beginnen.');
export type IdleSettings=z.infer<typeof idleSettings>;
export type EnergyMode='active'|'standby'|'deep';
export type EnergySelection=EnergyMode|'lidar';
export const defaults:IdleSettings={
  enabled:true,standby:2,deep:10,lidarSeconds:60,autoLidar:true,autoStandby:true,autoDeep:true
};

export class Standby {
  mode:EnergyMode='active';
  since=performance.now();
  settings:IdleSettings;
  private manualDeep=false;
  private taskOnly=false;
  get scheduled(){return this.taskOnly;}
  get automaticDeep(){return this.mode==='deep'&&!this.manualDeep;}
  private dockUntil=-Infinity;
  private change:(mode:EnergyMode)=>void;
  constructor(settings:IdleSettings,change:(mode:EnergyMode)=>void){
    this.settings=settings;
    this.change=change;
  }
  set(mode:EnergyMode,now=performance.now()){
    this.taskOnly=false;
    this.manualDeep=mode==='deep';
    this.since=now-(mode==='standby'?this.settings.standby:mode==='deep'?this.settings.deep:0)*60000;
    this.transition(mode);
  }
  private transition(mode:EnergyMode){
    if(this.mode===mode)return;
    this.mode=mode;
    this.change(mode);
  }
  tick(busy:boolean,now=performance.now(),keepMicrophone=false,dockTask=false){
    // Load changes and short sensor outages can hide a confirmed dock.
    // This grace period only affects sleep, never the driving interlocks.
    if(keepMicrophone)this.dockUntil=now+90_000;
    if(this.taskOnly){
      if(dockTask)return;
      this.taskOnly=false;
      this.transition('deep');
    }
    if(busy)return this.set('active',now);
    if(this.manualDeep||!this.settings.enabled)return;
    if(this.mode==='deep'){
      if(keepMicrophone)this.transition(this.settings.autoStandby?'standby':'active');
      else if(dockTask){
        this.taskOnly=true;
        this.transition('standby');
      }
      return;
    }
    const minutes=(now-this.since)/60000;
    if(now>=this.dockUntil&&this.settings.autoDeep&&minutes>=this.settings.deep)this.transition('deep');
    else if(this.settings.autoStandby&&minutes>=this.settings.standby)this.transition('standby');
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
