import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {defaultCompanion,schemas,type Annotation,type Grid,type Mode,type Pose,type Revision,type Segment,type ToolName} from './schema.ts';
import {scanMatcher} from './scan-map.ts';
import type {PowerSample,ScanSample} from './hardware.ts';
import {Store} from './store.ts';
import {BatteryEstimate,batteryCharge,voltageSampleInterval} from './battery.ts';
import {demoGrid,inside,route} from './planning.ts';
import {defaultWakeWords,type VoiceLanguage} from './voice.ts';

type Job = {id:string;action:string;status:'running'|'completed'|'blocked'|'cancelled'|'localization required';detail?:string;displacement?:number};
const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));

export class Robot extends EventEmitter {
  mode:Mode='remote';
  provider=false;
  floor:string|null=null;
  setupFloor:string|null=null;
  revision:string|null=null;
  pose:Pose|null=null;
  job:Job|null=null;
  charging=false;
  simulatedBattery=78;
  batteryHelp=false;
  private activityAfter=performance.now()+60_000;
  private activityAllowed=false;
  power:PowerSample|null=null;
  batteryCapacityAh:number|null;
  private batteryEstimate=new BatteryEstimate();
  private lastVoltageSample=0;

  updatePower(sample:PowerSample|null) {
    this.power=sample;
    if(!sample) return;
    this.batteryEstimate.update(sample);
    if(sample.voltage>0&&sample.observedAt-this.lastVoltageSample>=voltageSampleInterval) {
      this.store.recordBatteryVoltage(sample);
      this.lastVoltageSample=sample.observedAt;
    }
  }

  setBatteryCapacity(capacityAh:number|null) {
    this.store.set('batteryCapacityAh',capacityAh);
    this.batteryCapacityAh=capacityAh;
  }
  scan:ScanSample|null=null;
  private matchers=new Map<string,ReturnType<typeof scanMatcher>>();
  private locationMap:Revision|null=null;
  private lastMatch=0;
  private lastMotion=0;
  private setupSimulation:{world:Grid;grid:Grid;pose:Pose;lastScan:number}|null=null;
  setupSlam:{grid:Grid;pose:Pose|null}|null=null;
  private previousMatch:{id:string;pose:Pose}|null=null;

  get liveScan() {
    return this.scan&&Date.now()-this.scan.observedAt<1500?this.scan:null;
  }

  updateScan(scan:ScanSample|null,moving:boolean) {
    this.scan=scan;
    const now=Date.now();
    if(moving) this.lastMotion=now;
    if(!this.liveScan||now-this.lastMotion<1800||this.mode==='setup') {
      this.pose=null;
      this.previousMatch=null;
      return;
    }
    if(now-this.lastMatch>=1800) this.matchLocation();
  }

  private matchLocation(floor?:string) {
    this.lastMatch=Date.now();
    const scan=this.liveScan;
    if(!scan||Date.now()-this.lastMotion<1800) return false;
    const floors=this.store.floors().filter(row=>row.active&&(!floor||row.name===floor));
    const active=new Set(floors.map(row=>row.active));
    for(const id of this.matchers.keys()) if(!active.has(id)) this.matchers.delete(id);
    const matches=floors.flatMap(row=>{
      const id=row.active!;
      let matcher=this.matchers.get(id);
      if(!matcher) {
        matcher=scanMatcher(this.store.revision(id).grid);
        this.matchers.set(id,matcher);
      }
      const match=matcher(scan);
      return match?[{...match,id,floor:row.name}]:[];
    }).sort((a,b)=>b.score-a.score);
    const best=matches[0];
    const expected=best&&(!matches[1]||best.score-matches[1].score>=.09)?best:null;
    const previous=this.previousMatch;
    this.previousMatch=expected;
    if(!expected||!previous||expected.id!==previous.id||
      Math.hypot(expected.pose.x-previous.pose.x,expected.pose.y-previous.pose.y)>.35||
      Math.cos(expected.pose.heading-previous.pose.heading)<.95) {
      this.pose=null;
      return false;
    }
    this.floor=expected.floor;
    this.revision=expected.id;
    if(this.locationMap?.id!==expected.id) this.locationMap=this.store.revision(expected.id);
    this.pose=expected.pose;
    return true;
  }

  setupGrid() {
    if(this.mode!=='setup') return null;
    if(this.setupSimulation) return this.setupSimulation.grid;
    return this.setupSlam?.grid??null;
  }
  readonly jobs=new Map<string,Job>();
  readonly moves:Segment[]=[];
  readonly proposals=new Map<string,{revision:string;zone:Annotation}>();
  private lease:{owner:string;until:number;linear:number;angular:number}|null=null;
  private work:AbortController|null=null;
  private lastTick=performance.now();

  readonly store:Store;
  readonly simulated:boolean;

  constructor(store:Store,simulated:boolean) {
    super();
    this.store=store;
    this.simulated=simulated;
    this.batteryCapacityAh=store.setting('batteryCapacityAh',null);
  }

  state() {
    const power=this.power&&Date.now()-this.power.observedAt<1500?this.power:null;
    const estimate=power?this.batteryEstimate.reading(this.batteryCapacityAh):null;
    const packCharge=power&&power.voltage>0
      ? estimate?.percent??Math.round(100*batteryCharge(power.voltage))
      : null;
    const map=this.simulated&&this.revision&&this.pose?this.store.revision(this.revision):this.locationMap;
    const rooms=map?.annotations.filter(entry=>entry.kind==='room'&&this.pose&&inside(this.pose,entry.vertices))??[];
    return {setupPose:this.setupSimulation?.pose??this.setupSlam?.pose??null,room:rooms.length===1?rooms[0].name:null,mode:this.mode,simulated:this.simulated,provider:this.provider,floor:this.floor,setupFloor:this.setupFloor,revision:this.revision,pose:this.pose,
      confidence:this.pose?(this.simulated?'verified':'estimated'):'unresolved',job:this.job,batteryHelp:this.batteryHelp,lease:Boolean(this.lease),telemetry:{battery:this.simulated?this.simulatedBattery:packCharge,voltage:this.simulated?11.8:power?.voltage??null,
      remainingMinutes:estimate?.remainingMinutes??null,dischargeAmps:estimate?.dischargeAmps??null,capacityAh:this.batteryCapacityAh,
      current:this.simulated?(this.charging?-.3:.2):power?.current??null,charging:this.simulated?this.charging:null,observedAt:this.simulated?Date.now():power?.observedAt??null},
      proposals:[...this.proposals].map(([id,value])=>({id,...value}))};
  }

  stop(reason='Stopped by operator') {
    this.lease=null;
    this.activityAllowed=false;
    this.work?.abort();
    this.work=null;
    if(this.job?.status==='running') Object.assign(this.job,{status:'cancelled',detail:reason});
    this.emit('change');
  }

  setProvider(available:boolean) {
    this.provider=available;
    if(!available&&this.mode==='autonomous') this.setMode('remote');
    this.emit('change');
  }

  setMode(mode:Mode) {
    if(mode==='autonomous'&&(!this.provider||!this.simulated)) throw new Error('Autonomous driving unavailable');
    this.stop('Mode changed');
    this.mode=mode;
    this.activityAllowed=mode==='autonomous';
    this.batteryHelp=false;
    this.activityAfter=performance.now()+60_000;
    this.setupFloor=null;
    this.setupSimulation=null;
    this.setupSlam=null;
    this.emit('change');
  }

  companionTick(now=performance.now()) {
    if(!this.simulated||!this.activityAllowed||this.mode!=='autonomous'||this.work||this.lease) return;
    const settings=this.store.setting('companion',defaultCompanion);
    if(this.simulatedBattery<=settings.lowBattery&&!this.charging) {
      if(this.batteryHelp) return;
      const map=this.revision?this.store.revision(this.revision):null;
      if(!this.pose||!map||map.annotations.filter(entry=>entry.kind==='dock').length!==1) {
        this.batteryHelp=true;
        return;
      }
      const job=this.command('dock',{}) as Job;
      const update=()=>{
        if(job.status==='running') return;
        this.off('change',update);
        this.batteryHelp=job.status==='blocked'||job.status==='localization required';
      };
      this.on('change',update);
      return;
    }
    this.batteryHelp=false;
    if(now<this.activityAfter||this.charging) return;
    this.activityAfter=now+120_000;
    if(settings.greeting) this.emit('greeting','Hello!');

  }

  select(floor:string) {
    const row=this.store.floors().find(row=>row.name===floor);
    if(!row) throw new Error('Unknown floor');
    this.stop('Floor changed');
    this.floor=floor;
    this.revision=row.active;
    this.pose=null;
  }

  startSetup(floor:string) {
    if(!this.simulated&&!this.liveScan) throw new Error('Map capture unavailable: a live LiDAR scan is required');
    if(!this.store.floors().some(row=>row.name===floor)) throw new Error('Unknown floor');
    this.setMode('setup');
    this.setupFloor=floor;
    if(this.simulated) {
      const world=demoGrid();
      this.setupSimulation={world,grid:{...world,cells:world.cells.map(()=>-1)},pose:{x:0,y:0,heading:0},lastScan:0};
      this.scanSimulation();
    }
    this.emit('change');
  }

  saveSetup() {
    if(this.mode!=='setup'||!this.setupFloor) throw new Error('No mapping session');
    this.scanSimulation();
    const grid=this.setupGrid();
    if(!grid) throw new Error('Warte, bis eine SLAM-Karte verfügbar ist.');
    const draft=this.store.saveDraft(this.setupFloor,grid);
    this.setMode('remote');
    return draft;
  }

  drive(owner:string,linear:number,angular:number) {
    if(!this.simulated||this.mode==='autonomous'||this.work) throw new Error('Manual drive unavailable');
    if(this.lease&&this.lease.owner!==owner&&this.lease.until>performance.now()) throw new Error('Another controller holds the lease');
    if(linear===0&&angular===0) { this.release(owner); return; }
    this.lease={owner,linear,angular,until:performance.now()+250};
  }

  release(owner:string) {
    if(this.lease?.owner===owner) this.lease=null;
  }

  tick(now=performance.now()) {
    const dt=Math.max(0,Math.min(.1,(now-this.lastTick)/1000));
    this.lastTick=now;
    if(!this.lease) return;
    if(this.lease.until<=now) { this.lease=null; return; }
    const distance=this.lease.linear*dt, turn=this.lease.angular*dt;
    const simulation=this.setupSimulation;
    if(simulation) {
      const pose=simulation.pose;
      const next={x:pose.x+distance*Math.cos(pose.heading),y:pose.y+distance*Math.sin(pose.heading),heading:wrap(pose.heading+turn)};
      const {world}=simulation;
      if(world.cells[this.simulationCell(world,next.x,next.y)]===0) simulation.pose=next;
      if(now-simulation.lastScan>=150) this.scanSimulation();
      return;
    }
    const pose=this.pose;
    if(pose&&this.revision) {
      const next={x:pose.x+distance*Math.cos(pose.heading),y:pose.y+distance*Math.sin(pose.heading),heading:wrap(pose.heading+turn)};
      if(!this.safeSegment(this.store.revision(this.revision),pose,next)) { this.lease=null; return; }
      this.pose=next;
      this.record(distance,turn);
    }
  }

  private simulationCell(grid:Grid,x:number,y:number) {
    const col=Math.floor((x-grid.origin.x)/grid.resolution);
    const row=Math.floor((y-grid.origin.y)/grid.resolution);
    return col>=0&&col<grid.width&&row>=0&&row<grid.height?row*grid.width+col:-1;
  }

  private scanSimulation() {
    const simulation=this.setupSimulation;
    if(!simulation) return;
    const {world,grid,pose}=simulation;
    const step=world.resolution/3;
    const range=Math.hypot(world.width,world.height)*world.resolution;
    for(let angle=0;angle<360;angle++) {
      const heading=pose.heading+angle*Math.PI/180;
      const dx=Math.cos(heading),dy=Math.sin(heading);
      for(let distance=0;distance<range;distance+=step) {
        const cell=this.simulationCell(world,pose.x+distance*dx,pose.y+distance*dy);
        if(cell<0) break;
        grid.cells[cell]=world.cells[cell];
        if(world.cells[cell]===100) break;
      }
    }
    simulation.lastScan=performance.now();
  }

  private record(distance:number,turn:number) {
    if(this.moves.length>=600) this.moves.shift();
    this.moves.push({distance,turn});
  }

  private safeSegment(map:Revision,from:Pose,to:Pose) {
    const length=Math.hypot(to.x-from.x,to.y-from.y);
    const steps=Math.max(1,Math.ceil(length/(map.grid.resolution/2)));
    for(let i=0;i<=steps;i++) {
      const p={x:from.x+(to.x-from.x)*i/steps,y:from.y+(to.y-from.y)*i/steps,heading:to.heading};
      const {origin,resolution}=map.grid;
      const cell=(value:number,offset:number)=>Math.floor((value-offset)/resolution);
      if(!route(map,p,q=>cell(p.x,origin.x)===cell(q.x,origin.x)&&cell(p.y,origin.y)===cell(q.y,origin.y))) return false;
    }
    return true;
  }

  private startJob(action:string,run:(signal:AbortSignal)=>Promise<Partial<Job>>) {
    if(this.work||this.lease) throw new Error('Motion already owned');
    const job:Job={id:randomUUID(),action,status:'running'};
    this.job=job;
    if(this.jobs.size>=100) this.jobs.delete(this.jobs.keys().next().value!);
    this.jobs.set(job.id,job);
    const controller=new AbortController();
    this.work=controller;
    this.emit('change');
    void run(controller.signal).then(result=>{
      if(!controller.signal.aborted) Object.assign(job,{status:'completed'},result);
    },error=>{
      if(!controller.signal.aborted) Object.assign(job,{status:'blocked',detail:String(error.message ?? error)});
    }).finally(()=>{
      if(this.work===controller) this.work=null;
      this.emit('change');
    });
    return job;
  }

  private async follow(map:Revision,path:Pose[],signal:AbortSignal) {
    let displacement=0;
    for(const target of path) {
      if(signal.aborted) return displacement;
      if(!this.pose||!this.safeSegment(map,this.pose,target)) throw new Error('Path intersects unavailable space');
      const initial=this.pose;
      const length=Math.hypot(target.x-initial.x,target.y-initial.y);
      const turn=wrap(target.heading-initial.heading);
      const steps=Math.max(1,Math.ceil(length/.04),Math.ceil(Math.abs(turn)/.15));
      for(let i=1;i<=steps;i++) {
        await new Promise(resolve=>setTimeout(resolve,35));
        if(signal.aborted) return displacement;
        this.pose={x:initial.x+(target.x-initial.x)*i/steps,y:initial.y+(target.y-initial.y)*i/steps,heading:wrap(initial.heading+turn*i/steps)};
        displacement+=length/steps;
      }
    }
    return displacement;
  }

  command(tool:ToolName,body:unknown):unknown {
    const args=schemas[tool].parse(body) as Record<string,unknown>;
    const label=String(args.name??'');
    const current=this.revision?this.store.revision(this.revision):null;
    switch(tool) {
      case 'stop-robot': this.stop('Stop tool requested'); return {status:'completed'};
      case 'get-job': return this.jobs.get(String(args.id))??{status:'unavailable'};
      case 'list-movements': return this.store.movements();
      case 'list-places': {
        const floors=this.store.floors().filter(floor=>!args.floor||floor.name.toLowerCase()===String(args.floor).toLowerCase());
        return floors.map(floor=>({
          floor:floor.name,active:floor.name===this.floor,revision:floor.active,
          places:floor.active?this.store.revision(floor.active).annotations.filter(entry=>entry.kind!=='keep-out'):[]
        }));
      }
      case 'get-robot-status': return this.state();
      case 'get-lidar-scan': {
        const scan=this.liveScan;
        if(!scan) return {status:'unavailable',detail:'No fresh LiDAR scan is available'};
        return {status:'completed',observedAt:scan.observedAt,frame:'laser',angleStartDegrees:-180,
          angleStepDegrees:1,laserYawDegrees:scan.yaw===null?null:scan.yaw*180/Math.PI,rangesMeters:scan.ranges};
      }
      case 'set-wake-word': {
        const word=defaultWakeWords[this.store.setting<VoiceLanguage>('voiceLanguage','en')];
        if(String(args.word).toLowerCase()!==word.toLowerCase()) return {status:'blocked',detail:'No commissioned model for this word'};
        this.store.set('wakeCandidate',word);
        this.store.set('wakeTested',false);
        return {status:'staged',word};
      }
      case 'create-zone': {
        if(!current) throw new Error('No active map');
        const id=randomUUID();
        this.proposals.set(id,{revision:current.id,zone:args.zone as Annotation});
        this.emit('change');
        return {status:'proposed',id};
      }
      case 'remember-position':
        if(!this.pose||!current) return {status:'localization required'};
        return this.store.annotate(current.id,[...current.annotations.filter(a=>a.name!==label),{kind:'pose',name:label,pose:this.pose}]);
      case 'remember-movement':
        if(!this.moves.length) return {status:'blocked',detail:'No manual movement recorded'};
        this.store.saveMovement(label,this.moves.slice());
        return {status:'completed',segments:this.moves.length};
      case 'relocalize':
        return this.startJob(tool,async signal=>{
          if(this.mode==='setup') return {status:'blocked',detail:'Finish mapping first'};
          if(!this.simulated) return this.matchLocation(args.floor as string|undefined)
            ?{detail:'Position estimated from LiDAR'}:{status:'localization required',detail:'Hold still within a mapped area while LiDAR searches for a unique match'};
          const candidates=this.store.floors().filter(f=>f.active&&(!args.floor||f.name===args.floor));
          if(candidates.length!==1) {
            this.pose=null;
            return {status:'localization required',detail:'Candidate floors: '+candidates.map(f=>f.name).join(', ')};
          }
          const chosen=candidates[0], map=this.store.revision(chosen.active!);
          const hint=(args.hint as Pose|undefined)??{x:0,y:0,heading:0};
          if(!route(map,hint,()=>true)) return {status:'localization required',detail:'Hint lies outside free space'};
          if(!signal.aborted) { this.floor=chosen.name; this.revision=map.id; this.pose=hint; }
          return {detail:'Simulator pose verified'};
        });
    }
    if(this.mode!=='autonomous'||!this.simulated) throw new Error('Autonomous driving unavailable');
    return this.startJob(tool,async signal=>{
      if(!this.pose||!current) return {status:'localization required'};
      const origin=this.pose;
      if(tool==='drive-distance') {
        const distance=Number(args.distance);
        const displacement=await this.follow(current,[{...origin,x:origin.x+distance*Math.cos(origin.heading),y:origin.y+distance*Math.sin(origin.heading)}],signal);
        return {displacement:Math.sign(distance)*displacement};
      }
      if(tool==='replay-movement') {
        const segments=this.store.movement(label);
        if(!segments) return {status:'blocked',detail:'Unknown movement'};
        let displacement=0;
        for(const segment of segments) {
          if(signal.aborted) break;
          const p=this.pose!;
          displacement+=await this.follow(current,[{x:p.x+segment.distance*Math.cos(p.heading),y:p.y+segment.distance*Math.sin(p.heading),heading:wrap(p.heading+segment.turn)}],signal);
        }
        return {displacement};
      }
      const matches=current.annotations.filter(a=>tool==='dock'?a.kind==='dock':a.name.toLowerCase()===label.toLowerCase()&&a.kind!=='keep-out');
      if(matches.length!==1) {
        const otherFloor=this.store.floors().some(f=>f.name!==current.floor&&f.active&&this.store.revision(f.active).annotations.some(a=>a.name.toLowerCase()===label.toLowerCase()));
        return {status:'blocked',detail:matches.length?'Ambiguous target':otherFloor?'Target is on another floor':'Unknown target'};
      }
      const target=matches[0];
      if(target.kind==='keep-out') throw new Error('Keep-out zone');
      const exact=target.kind==='room'?target.arrival:target.kind==='pose'?target.pose:target.kind==='dock'?target.approach:null;
      const path=route(current,origin,p=>target.kind==='poi'?Math.hypot(p.x-target.center.x,p.y-target.center.y)<=target.radius:
        Math.hypot(p.x-exact!.x,p.y-exact!.y)<=current.grid.resolution*Math.SQRT1_2);
      if(!path) return {status:'blocked',detail:'No reachable target pose'};
      if(exact) path.push(exact);
      const displacement=await this.follow(current,path,signal);
      if(tool==='dock'&&!signal.aborted) { this.charging=true; return {detail:'Simulated charging confirmed',displacement}; }
      return {displacement};
    });
  }
}
