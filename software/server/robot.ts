import {corridor} from './corridor.ts';
import {carpetPlan} from './carpet.ts';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {defaultCharging,defaultCompanion,defaultDocking,schemas,type Annotation,type ChargingSettings,type DockingSettings,type DockRecording,type DockStation,type Grid,type MapTexture,type Mode,type Pose,type Revision,type Segment,type ToolName} from './schema.ts';
import {dockStart} from '../docking.ts';
import {checkDockLane,consensusPose,dockPose,learnCorner,measureDock,medianScan,relativeToDock,type DockLeg} from './dock-reference.ts';
import {dockEntrySweep,dockExitClear,dockLaneMap,dockRetryLane,exitPose,exitSweep,planDockExit,protectedPoint,withStoppingRoom} from './dock-exit.ts';
import {atDockRecordingStart,DockStartMissed} from './movement.ts';
import {DockVisibilityStop} from './navigation.ts';
import {scanMatcher} from './scan-map.ts';
import {liveMap} from './live-map.ts';
import {changes} from './changes.ts';
import {confirmed,reviewPatch,type Review} from './map-review.ts';
import {extendGrid,mapAlignment} from './map-extension.ts';
import {navigationFault,type PowerSample,type ScanSample,type WheelSample} from './hardware.ts';
import {Store} from './store.ts';
import {BatteryEstimate,DockContact,batteryCharge,estimateVoltageRuntime,possibleDockContact,voltageSampleInterval} from './battery.ts';
import {demoGrid,dockSegmentFree,inside,mapCell,navigationGrid,route,segmentFree,smoothPath} from './planning.ts';
import {defaultWakeWords,type VoiceLanguage} from './voice.ts';

type Job = {id:string;action:string;status:'running'|'paused'|'completed'|'blocked'|'cancelled'|'localization required';detail?:string;displacement?:number;
  route?:{revision:string;points:Pose[]}};
const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const sameLocation=(a:Pose,b:Pose)=>Math.hypot(a.x-b.x,a.y-b.y)<=.35&&Math.cos(a.heading-b.heading)>=.95;

export class Robot extends EventEmitter {
  mode:Mode='remote';
  provider=false;
  floor:string|null=null;
  setupFloor:string|null=null;
  private setupExtension:{base:Revision;start:Pose;reference:Pose|null}|null=null;
  revision:string|null=null;
  private mapUpdates=0;
  private currentPose:Pose|null=null;
  private lastKnownPose:{revision:string;pose:Pose}|null=null;
  private lastRoom:string|null=null;
  get pose(){return this.currentPose;}
  set pose(pose:Pose|null){
    this.currentPose=pose;
    if(pose&&this.revision)this.lastKnownPose={revision:this.revision,pose:{...pose}};
  }
  job:Job|null=null;
  charging=false;
  simulatedBattery=78;
  batteryHelp=false;
  private activityAfter=performance.now()+60_000;
  private activityAllowed=false;
  dockingSettings:DockingSettings;
  chargingSettings:ChargingSettings;
  private dockIdleSince=performance.now();
  private nextDockAttempt=0;
  private dockingCancelled=false;
  private stationaryNavigation:AbortSignal|null=null;
  private powerMoving=false;
  private lastLoadSwitchSample=0;
  prepareDock?: (signal:AbortSignal,requirePose?:boolean)=>Promise<void>;
  parkDockLidar?: ()=>void;
  power:PowerSample|null=null;
  batteryCapacityAh:number|null;
  private batteryEstimate=new BatteryEstimate();
  private dockContact=new DockContact();
  private lastVoltageSample=0;
  private voltageRuntime:number|null=null;

  get needsDockPowerCheck(){return this.dockContact.needsLowLoadCheck;}

  // Electrical contact may disappear while the chassis is still in the cradle.
  // Only trust the taught endpoint with a fresh fused pose or an odometry anchor.
  dockAnchorValid?:()=>boolean;
  private readonly dockReference:{revision:string;name:string;yaw:number;ranges:(number|null)[]}|null;
  private dockMatches=0;
  private dockSampleAt=0;
  private checkDockScan(scan:ScanSample|null,moving:boolean,now:number){
    const ref=this.dockReference;
    if(!ref||this.revision!==ref.revision||moving||this.mode!=='remote'||!scan||
       scan.yaw!==ref.yaw||scan.observedAt>now||now-scan.observedAt>300){
      this.dockMatches=0;
      return;
    }
    if(scan.observedAt<=this.dockSampleAt)return;
    if(scan.observedAt-this.dockSampleAt>350)this.dockMatches=0;
    this.dockSampleAt=scan.observedAt;
    let near=0,far=0;
    ref.ranges.forEach((range,i)=>{
      const actual=scan.ranges[i];
      if(!range||!actual)return;
      const delta=Math.abs(actual-range);
      if(range<=.6&&delta<.025)near++;
      if(range>.6&&range<=5&&delta<.08)far++;
    });
    // The confirmed cradle has 93 close returns and 88 room returns.
    this.dockMatches=near>=78&&far>=66?this.dockMatches+1:0;
  }
  get checkingDockScan(){
    return this.dockMatches>0&&this.dockMatches<3&&Date.now()-this.dockSampleAt<=300;
  }
  get dockDeparture(){
    if(this.simulated||this.mode!=='remote')return null;
    const now=Date.now();
    if(this.dockContact.connected&&this.power&&this.power.voltage>0&&
       this.power.observedAt<=now&&now-this.power.observedAt<1500)return 'contact';
    if(this.dockMatches>=3&&this.dockReference?.revision===this.revision&&
       !this.powerMoving&&now-this.dockSampleAt<=300)return 'scan';
    const pose=this.pose,map=this.locationMap;
    if(!pose||!map||map.id!==this.revision||this.powerMoving)return null;
    const scan=this.liveScan;
    const anchored=this.dockAnchorValid?.();
    if(!anchored&&(!this.confirmedScanPose||!scan||scan.yaw===null||scan.observedAt>now||
        now-scan.observedAt>300||scan.ranges.filter(r=>r!==null).length<90))return null;
    const matches=map.annotations.filter(a=>a.kind==='dock'&&a.finalApproach&&
      Math.hypot(pose.x-a.approach.x,pose.y-a.approach.y)<.045&&
      Math.abs(wrap(pose.heading-a.approach.heading))<.15);
    return matches.length===1?'station':null;
  }

  get shouldCheckDockAfterMotion(){
    if(this.dockContact.connected)return true;
    const pose=this.pose;
    const map=this.locationMap;
    return !!pose&&!!map&&map.id===this.revision&&map.annotations.some(station=>
      station.kind==='dock'&&station.finalApproach===true&&
      Math.hypot(station.approach.x-pose.x,station.approach.y-pose.y)<=.15&&
      Math.abs(wrap(station.approach.heading-pose.heading))<=.30);
  }

  updatePower(sample:PowerSample|null,moving=false,loadSwitching=false,lowLoad=true) {
    this.power=sample;
    this.powerMoving=moving;
    if(loadSwitching&&sample) this.lastLoadSwitchSample=sample.observedAt;
    const pose=this.pose;
    const atStation=!!pose&&!this.navigating&&!!this.liveScan&&this.locationMap?.id===this.revision&&
      !!this.locationMap?.annotations.some(a=>a.kind==='dock'&&a.finalApproach&&
        Math.hypot(a.approach.x-pose.x,a.approach.y-pose.y)<.06&&Math.abs(wrap(a.approach.heading-pose.heading))<.12);
    if(this.dockContact.update(loadSwitching?null:sample,moving,this.chargingSettings,lowLoad,undefined,atStation)) this.emit('dock-contact');
    if(!sample) return;
    this.batteryEstimate.update(sample);
    if(sample.voltage>0&&sample.observedAt-this.lastVoltageSample>=voltageSampleInterval) {
      this.store.recordBatteryVoltage(sample);
      this.lastVoltageSample=sample.observedAt;
      this.voltageRuntime=estimateVoltageRuntime(this.store.batteryVoltageHistory(sample.observedAt),sample.observedAt);
    }
  }

  setBatteryCapacity(capacityAh:number|null) {
    this.store.set('batteryCapacityAh',capacityAh);
    this.batteryCapacityAh=capacityAh;
  }
  scan:ScanSample|null=null;
  private matchers=new Map<string,ReturnType<typeof scanMatcher>>();
  private locationMap:Revision|null=null;
  private navigationLive:ReturnType<typeof liveMap>|null=null;
  private navigationLivePose:Pose|null=null;
  resetLocationEvidence(){
    this.navigationLive=null;
    this.navigationLivePose=null;
    this.observations=null;
    this.previousMatch=null;
  }
  private observations:ReturnType<typeof changes>|null=null;
  reviewMap?: (patch:string)=>Promise<boolean>;
  navigationHelp?: import('./recovery.ts').Help;
  prepareLidar?:(tool:ToolName,signal?:AbortSignal)=>Promise<void>;
  private reviewing=false;
  private nextReview=0;
  private confirmedScanPose=true;
  motionNear(pose:Pose,distance:number){return this.observations?.movingNearby(pose.x,pose.y,distance)??false;}
  movingCells(){return this.observations?.movingCells()??[];}
  observeRoute(hits:Set<number>,free:Set<number>,now:number){
    this.observations?.observe(hits,free,now,false);
  }
  overlay(now=Date.now()){
    if(!this.pose||!this.liveScan||this.mode==='setup'||this.navigationLive?.map.id!==this.revision)return null;
    return this.observations?.overlay(now)??null;
  }
  async proposeChanges(blocked:()=>boolean){
    const now=Date.now();
    const idle=()=>!blocked()&&!this.work&&!this.lease&&!this.navigating&&this.mode==='remote'&&!this.setupFloor;
    if(this.reviewing||now<this.nextReview||this.simulated||!idle()||!this.pose)return;
    const layer=this.overlay();
    if(!layer||layer.moving.length)return;
    const {stable,cleared,revision}=layer;
    if(stable.length+cleared.length<3)return;
    this.nextReview=now+30000;
    const pending=this.store.pendingDraft(revision);
    const learned=this.store.setting<number[]>('learned:'+revision,[]);
    if(!pending){
      const base=this.store.revision(revision);
      // Do not turn a closed passage into a lasting map change. Structural
      // removals can still be proposed for manual review, never auto-applied.
      if(stable.length>=3&&!reviewPatch(base,stable,[],learned,this.pose))return;
      const draft=this.store.lidarDraft(revision,stable,cleared);
      if(!draft)return;
      const status=cleared.every(i=>learned.includes(i))?'Zweitprüfung':'Nur manuell';
      this.store.set('review:'+draft.id,{id:draft.id,first:now,x:this.pose.x,y:this.pose.y,added:stable,cleared,status});
      this.mapUpdates++;return;
    }
    const key='review:'+pending;
    const review=this.store.setting<Review|null>(key,null);
    if(!review||!this.reviewMap)return;
    if(now-review.first>7*86400000){this.store.set(key,{...review,status:'Abgelaufen'});this.mapUpdates++;return;}
    if(!confirmed(review,this.pose,stable,cleared,now))return;
    const base=this.store.revision(revision);
    const patch=reviewPatch(base,review.added,review.cleared,learned,this.pose);
    if(!patch)return;
    this.reviewing=true;
    const tracker=this.observations;
    try{
      this.nextReview=now+15*60000;
      const accepted=await this.reviewMap(patch);
      if(!idle()||this.observations!==tracker||!this.pose||this.revision!==revision||
        this.store.pendingDraft(revision)!==pending||!this.store.floors().some(f=>f.active===revision))return;
      const current=this.overlay();
      if(!current||current.moving.length||!confirmed(review,this.pose,current.stable,current.cleared,Date.now()))return;
      if(!accepted){this.store.set(key,{...review,status:'Agent: nicht übernommen'});this.mapUpdates++;return;}
      if(!reviewPatch(base,review.added,review.cleared,learned,this.pose))return;
      this.store.set('learned:'+pending,[...learned.filter(i=>!review.cleared.includes(i)),...review.added]);
      this.store.set(key,{...review,status:'Agent: übernommen'});
      this.store.activate(base.floor,pending);
      this.select(base.floor);this.emit('change');
    }finally{this.reviewing=false;}
  }
  private lastMatch=0;
  private lastMotion=0;
  private setupSimulation:{world:Grid;grid:Grid;pose:Pose;lastScan:number}|null=null;
  setupSlam:{grid:Grid;pose:Pose|null}|null=null;
  private previousMatch:{id:string;pose:Pose}|null=null;
  private localizationFloor:string|null=null;
  readonly poiDeletions=new Map<string,{revision:string;floor:string;name:string}>();
  hardwareNavigation:((map:Revision,path:Pose[],signal:AbortSignal,alignAtGoal:boolean,failure?:{goal:Pose;error:Error},dockStraight?:boolean,corner?:DockLeg,dockExit?:boolean,contactSeen?:()=>boolean,dockFootprint?:boolean,dockLocalTurn?:boolean,preciseArrival?:boolean)=>Promise<number>)|null=null;
  replayDockRecording?: (map:Revision,recording:DockRecording,signal:AbortSignal,contactSeen:()=>boolean)=>Promise<number>;
  hardwareUndock?: (signal:AbortSignal)=>Promise<{distance:number;angle:number}>;
  get navigating() {
    return (this.job?.status==='running'||this.job?.status==='paused')&&['navigate-to','navigate-point','drive-distance','dock','undock'].includes(this.job.action);
  }

  controlNavigation(id:string,action:'pause'|'resume'|'cancel') {
    const job=this.job;
    if(!this.navigating||!job||job.id!==id) throw new Error('Diese Navigation ist nicht mehr aktiv');
    if(action==='cancel') this.stop('Navigation abgebrochen');
    else {
      job.status=action==='pause'?'paused':'running';
      if(action==='pause') this.emit('navigation-pause');
      this.emit('change');
    }
    return job;
  }

  async waitForNavigation(signal:AbortSignal) {
    if(this.job?.status!=='paused') return 0;
    const started=performance.now();
    while(this.job?.status==='paused') await delay(50,undefined,{signal});
    return performance.now()-started;
  }

  get liveScan() {
    return this.scan&&Date.now()-this.scan.observedAt<1500?this.scan:null;
  }

  updateScan(scan:ScanSample|null,moving:boolean,continuous=false,confirmedPose=true,odometryOnly=false) {
    this.scan=scan;
    this.confirmedScanPose=confirmedPose;
    const now=Date.now();
    this.checkDockScan(scan,moving||this.navigating,now);
    if(moving) this.lastMotion=now;
    if(odometryOnly){
      this.previousMatch=null;
      return;
    }
    if(!this.simulated&&this.navigating&&!this.stationaryNavigation) {
      this.lastMotion=now;
      this.previousMatch=null;
      return;
    }
    if(!this.liveScan||now-this.lastMotion<1800||this.mode==='setup') {
      if(!continuous||this.mode==='setup')this.pose=null;
      this.previousMatch=null;
      return;
    }
    if((!continuous||!this.pose)&&now-this.lastMatch>=1800) this.matchLocation();
    if(this.pose&&this.revision) this.navigationMap(this.store.revision(this.revision));
  }

  private navigationMap(base:Revision) {
    if(this.simulated) return base;
    const pose=this.pose,previous=this.navigationLivePose;
    // Discard evidence after a floor/revision change or a localization jump.
    if(this.navigationLive?.map.id!==base.id||pose&&previous&&
      (Math.hypot(pose.x-previous.x,pose.y-previous.y)>.25||Math.abs(wrap(pose.heading-previous.heading))>.25)) {
      this.navigationLive=null;
    }
    if(!this.navigationLive){
      const tracker=this.observations=changes(base);
      this.nextReview=0;
      this.navigationLive=liveMap(base,(hits,free,now)=>tracker.observe(hits,free,now,!this.navigating&&this.confirmedScanPose));
    }
    if(pose&&this.liveScan) {
      this.navigationLive.update(this.liveScan,pose);
      this.navigationLivePose={...pose};
    }
    return this.navigationLive.map;
  }

  private matchLocation(floor?:string) {
    this.lastMatch=Date.now();
    const scan=this.liveScan;
    if(!scan||Date.now()-this.lastMotion<1800) return false;
    const selected=floor??this.localizationFloor;
    const floors=this.store.floors().filter(row=>row.active&&(!selected||row.name===selected));
    const active=new Set(floors.map(row=>row.active));
    for(const id of this.matchers.keys()) if(!active.has(id)) this.matchers.delete(id);
    const matches=floors.flatMap(row=>{
      const id=row.active!;
      let matcher=this.matchers.get(id);
      if(!matcher) {
        matcher=scanMatcher(this.store.revision(id).grid);
        this.matchers.set(id,matcher);
      }
      let match=matcher(scan);
      // The coarse global search can miss the station behind the close wall.
      // Require independent scan agreement below, even with external power.
      if(this.power&&Date.now()-this.power.observedAt<600&&this.power.current<.15&&
        (this.dockContact.connected||this.power.voltage>=12.3)){
        for(const station of this.store.revision(id).annotations){
          if(station.kind!=='dock'||!station.finalApproach)continue;
          const tip=station.approach,local=matcher(scan,tip);
          if(local&&local.score>=.8&&local.score>=(match?.score??0)-.02&&
            Math.hypot(local.pose.x-tip.x,local.pose.y-tip.y)<.06&&Math.abs(wrap(local.pose.heading-tip.heading))<.12)
            match=local;
        }
      }
      return match?[{...match,id,floor:row.name}]:[];
    }).sort((a,b)=>b.score-a.score);
    const best=matches[0];
    const expected=best&&(!matches[1]||best.score-matches[1].score>=.09)?best:null;
    const previous=this.previousMatch;
    this.previousMatch=expected;
    if(!expected||!previous||expected.id!==previous.id||!sameLocation(expected.pose,previous.pose)) {
      return false;
    }
    this.floor=expected.floor;
    this.revision=expected.id;
    if(this.locationMap?.id!==expected.id) this.locationMap=this.store.revision(expected.id);
    this.pose=expected.pose;
    return true;
  }

  async locateForExtension(base:Revision):Promise<Pose> {
    const error='Keine eindeutige Position auf dieser Karte gefunden. Stelle den Roboter in einen bereits erfassten Bereich und versuche es erneut.';
    if(this.simulated) {
      const start=(this.floor===base.floor&&this.pose)||{x:0,y:0,heading:0};
      if(mapCell(base.grid,start)===0) return start;
      throw new Error(error);
    }
    this.stop('LiDAR-Lokalisierung');
    const match=scanMatcher(base.grid);
    const deadline=performance.now()+8000;
    let observedAt=Date.now();
    let previous:Pose|null=null;
    let lastMotion=this.lastMotion;
    while(performance.now()<deadline) {
      const scan=this.liveScan;
      if(this.lastMotion!==lastMotion) {
        previous=null;
        lastMotion=this.lastMotion;
      }
      if(scan&&scan.observedAt>observedAt&&Date.now()-lastMotion>=1800&&!this.navigating) {
        observedAt=scan.observedAt;
        const current=match(scan)?.pose??null;
        if(current&&previous&&sameLocation(previous,current)) return current;
        previous=current;
      }
      await delay(150);
    }
    throw new Error(error);
  }

  private setupMeasurement() {
    if(this.mode!=='setup') return null;
    if(this.setupSimulation) return this.setupSimulation.grid;
    return this.setupSlam?.grid??null;
  }
  private setupAlignment() {
    const extension=this.setupExtension;
    const reference=extension?.reference??this.setupSlam?.pose;
    if(!extension||!reference) return null;
    extension.reference=reference;
    return mapAlignment(extension.start,reference);
  }

  setupGrid() {
    const measurement=this.setupMeasurement();
    if(!measurement||!this.setupExtension) return measurement;
    const alignment=this.setupAlignment();
    return alignment?extendGrid(this.setupExtension.base.grid,measurement,alignment).grid:null;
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
    this.dockReference=store.setting('dockScanReference',null);
    this.dockingSettings=store.setting('docking',defaultDocking);
    this.chargingSettings=store.setting('chargingSettings',defaultCharging);
    this.batteryCapacityAh=store.setting('batteryCapacityAh',null);
    this.floor=store.setting('selectedFloor',null);
    this.localizationFloor=this.floor;
    this.revision=store.floors().find(row=>row.name===this.floor)?.active??null;
    this.lastRoom=store.setting('lastRoom',null);
  }

  state() {
    const power=this.power&&Date.now()-this.power.observedAt<1500?this.power:null;
    const charging=this.simulated?this.charging:power&&power.voltage>0?this.dockContact.connected:null;
    const estimate=power?this.batteryEstimate.reading(this.batteryCapacityAh):null;
    const packCharge=power&&power.voltage>0
      ? estimate?.percent??Math.round(100*batteryCharge(power.voltage))
      : null;
    const map=this.simulated&&this.revision&&this.pose?this.store.revision(this.revision):this.locationMap;
    const rooms=map?.annotations.filter(entry=>entry.kind==='room'&&this.pose&&inside(this.pose,entry.vertices))??[];
    const room=rooms.length===1?rooms[0].name:null;
    if(room&&room!==this.lastRoom){
      this.lastRoom=room;
      this.store.set('lastRoom',room);
    }
    let setupPose=this.setupSimulation?.pose??this.setupSlam?.pose??null;
    const alignment=this.setupAlignment();
    if(setupPose&&alignment) setupPose={...alignment.toMap(setupPose.x,setupPose.y),heading:wrap(setupPose.heading+alignment.angle)};
    return {dockDeparture:this.dockDeparture,setupPose,setupBase:this.setupExtension?.base.id??null,room,lastRoom:this.lastRoom,mode:this.mode,simulated:this.simulated,provider:this.provider,floor:this.floor,setupFloor:this.setupFloor,revision:this.revision,pose:this.pose,lastKnownPose:this.lastKnownPose,
      confidence:this.pose?(this.simulated?'verified':'estimated'):'unresolved',job:this.job,batteryHelp:this.batteryHelp,lease:Boolean(this.lease),telemetry:{battery:this.simulated?this.simulatedBattery:packCharge,voltage:this.simulated?11.8:power?.voltage??null,
      remainingMinutes:power&&power.voltage>0&&!charging?this.voltageRuntime:null,dischargeAmps:estimate?.dischargeAmps??null,capacityAh:this.batteryCapacityAh,
      current:this.simulated?(this.charging?-.3:.2):power?.current??null,charging,observedAt:this.simulated?Date.now():power?.observedAt??null},
      dockingSettings:this.dockingSettings,chargingSettings:this.chargingSettings,proposals:[...this.proposals].map(([id,value])=>({id,...value})),
      mapUpdates:this.mapUpdates,poiDeletions:[...this.poiDeletions].map(([id,value])=>({id,...value}))};
  }

  stop(reason='Stopped by operator') {
    if(this.navigating&&this.job?.action==='dock')this.dockingCancelled=true;
    this.lease=null;
    this.activityAllowed=false;
    this.work?.abort();
    this.work=null;
    if(this.job?.status==='running'||this.job?.status==='paused') Object.assign(this.job,{status:'cancelled',detail:reason});
    this.emit('stop');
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
    this.setupExtension=null;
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
      this.batteryHelp=!this.pose||!map?.annotations.some(entry=>entry.kind==='dock'&&entry.finalApproach);
      return;
    }
    this.batteryHelp=false;
    if(now<this.activityAfter||this.charging) return;
    this.activityAfter=now+120_000;
    if(settings.greeting) this.emit('greeting','Hello!');

  }

  dockActivity() {
    this.dockIdleSince=performance.now();
    this.dockingCancelled=false;
    if(this.simulated)this.charging=false;
  }

  setDocking(settings:DockingSettings) {
    this.store.set('docking',settings);
    this.dockingSettings=settings;
    this.dockingCancelled=false;
    this.dockIdleSince=performance.now();
    this.nextDockAttempt=0;
  }

  setCharging(settings:ChargingSettings) {
    this.store.set('chargingSettings',settings);
    this.chargingSettings=settings;
    this.dockContact.update(null,false);
  }

  dockingTick(busy:boolean,now=performance.now()) {
    if(busy||this.work||this.lease||this.mode==='setup'){
      this.dockIdleSince=now;
      return;
    }
    const settings=this.dockingSettings;
    if((!settings.lowBatteryEnabled&&!settings.idleEnabled)||this.dockingCancelled||now<this.nextDockAttempt||
      !this.revision||!this.simulated&&!this.hardwareNavigation) return;
    const {battery,charging}=this.state().telemetry;
    if(charging||!(settings.lowBatteryEnabled&&battery!==null&&battery<=settings.batteryPercent||
      settings.idleEnabled&&now-this.dockIdleSince>=settings.idleMinutes*60_000))return;
    const map=this.store.revision(this.revision);
    if(!map.annotations.some(a=>a.kind==='dock'&&a.finalApproach))return;
    this.startDock(map,'');
    this.nextDockAttempt=now+60_000;
  }

  private async dockPower(signal:AbortSignal,verifyContact=false,baseline?:PowerSample) {
    const start=Date.now();
    const settings=this.chargingSettings;
    if(verifyContact&&settings.detectUnderLoad)this.parkDockLidar?.();
    let deadline=performance.now()+(verifyContact?9000+settings.confirmSeconds*1000:6500);
    let last=0;
    const probe=new DockContact();
    const readings:PowerSample[]=[];
    while(performance.now()<deadline){
      const paused=await this.waitForNavigation(signal);
      if(paused){deadline+=paused;probe.update(null,false);readings.length=0;}
      signal.throwIfAborted();
      const sample=this.power;
      if(sample&&sample.voltage>0&&!this.powerMoving&&sample.observedAt>this.lastLoadSwitchSample&&
        sample.observedAt>=start+650&&sample.observedAt<=Date.now()&&Date.now()-sample.observedAt<600&&sample.observedAt>last){
        if(!verifyContact){
          if(sample.observedAt-last>600)readings.length=0;
          readings.push(sample);
          if(readings.length>=5){
            const median=(key:'current'|'voltage')=>readings.map(s=>s[key]).sort((a,b)=>a-b)[2];
            return {...sample,current:median('current'),voltage:median('voltage')};
          }
          last=sample.observedAt;
          await delay(80,undefined,{signal});
          continue;
        }
        if(probe.update(sample,false,settings,true,baseline)){
          const wasConnected=this.dockContact.connected;
          this.dockContact=probe;
          if(!wasConnected)this.emit('dock-contact');
          return sample;
        }
        last=sample.observedAt;
      }
      await delay(100,undefined,{signal});
    }
    if(!verifyContact||!last||Date.now()-last>=600)throw Error('Keine aktuellen Strom- und Spannungswerte zum Andocken.');
    return null;
  }

  private dockPath(map:Revision,origin:Pose,station:DockStation) {
    const {approach:tip,corner}=station;
    if(station.recording){
      const {start}=station.recording;
      const aligned=atDockRecordingStart(origin,start);
      try{
        return {entry:start,target:tip,path:aligned?[]:this.navigationPath(map,origin,start,null)};
      }catch(error){
        if(!this.hardwareNavigation||Math.hypot(origin.x-start.x,origin.y-start.y)>.26||
          !(error instanceof Error)||error.message!=='Kein erreichbarer Weg zum Ziel')throw error;
        return {entry:start,target:tip,path:[],failure:{goal:start,error}};
      }
    }
    const heading=tip.heading;
    if(corner){
      checkDockLane(this.store.revision(map.id),corner);
      checkDockLane(map,corner);
      const entry=dockPose(tip,-corner.entryDistance),relative=relativeToDock(tip,origin);
      const aligned=relative.x>=-corner.entryDistance-.05&&relative.x<=.04&&
        Math.abs(relative.y)<.055&&Math.abs(relative.heading)<.15;
      return {entry,target:tip,path:aligned?[]:this.navigationPath(map,origin,entry,null)};
    }
    const lane=this.taughtStraightLane(map,station.name);
    const entry={...dockStart(tip),heading},target={...tip,heading};
    const exact=this.store.setting(`dock-lane:${map.id}:${station.name}`,null)!==null;
    const clear=(from:Pose)=>exact?dockExitClear(lane,dockEntrySweep(from,target)):dockSegmentFree(lane,from,target);
    if(!clear(entry))throw Error('Die letzten 30 cm zur Ladestation sind nicht frei.');
    const relative=relativeToDock(tip,origin);
    const aligned=relative.x>=(exact?-.55:-.44)&&relative.x<(exact?-.012:-.05)&&
      Math.abs(relative.y)<.035&&Math.abs(relative.heading)<.09&&clear(origin);
    if(aligned)return {entry:origin,target,path:[]};
    try {
      return {entry,target,path:this.navigationPath(map,origin,entry,null)};
    } catch(error) {
      // A verified straight lane can begin inside the normal planner's wall
      // buffer. Join it farther along, while still routing and aligning normally.
      if(!exact||!this.hardwareNavigation)throw error;
      for(const distance of [.24,.22,.20,.18,.16,.14,.12]){
        const closer=dockPose(tip,-distance);
        if(!this.safeSegment(map,closer,closer)||!clear(closer))continue;
        try {
          return {entry:closer,target,path:this.navigationPath(map,origin,closer,null)};
        } catch { /* Try the next checked point on the approach axis. */ }
      }
      throw error;
    }
  }

  private taughtStraightLane(map:Revision,label:string){
    const edges=this.store.setting<number[]>(`dock-lane:${map.id}:${label}`,[]);
    if(!edges.length)return map;
    const cells=map.grid.cells.slice();
    for(const id of edges)if(cells[id]===100)cells[id]=0;
    return {...map,grid:{...map.grid,cells}};
  }

  testDock(revision:string,label:string,distance:number){
    if(this.simulated||this.mode!=='remote'||this.revision!==revision||!this.state().telemetry.charging)
      throw Error('Den Test am bestätigten Ladekontakt auf der aktiven Karte starten.');
    const map=this.activeMap(this.floor);
    const stations=map.annotations.filter((a):a is DockStation=>a.kind==='dock'&&a.name.toLowerCase()===label.toLowerCase());
    if(map.id!==revision||stations.length!==1||!stations[0].corner||!Number.isFinite(distance)||
      distance<.08||distance>stations[0].corner.entryDistance)
      throw Error('Eine eingelernte Ladestation und eine gültige Teststrecke sind erforderlich.');
    return this.startDock(map,label,distance);
  }

  private async undockOnOdometry(signal:AbortSignal) {
    this.dockMatches=0;
    if(!this.hardwareUndock)throw Error('Odometrie-Ausfahrt ist nicht verfügbar.');
    const result=await this.hardwareUndock(signal);
    signal.throwIfAborted();
    this.dockContact=new DockContact();
    return result;
  }

  private async departAndLocate(map:Revision,signal:AbortSignal) {
    if((this.state().telemetry.battery??0)<17)throw Error('Ausdocken gesperrt: mindestens 17 % Akku erforderlich.');
    if(!this.prepareDock)throw Error('LiDAR-Lokalisierung nach dem Ausdocken ist nicht verfügbar.');
    const job=this.job!;
    job.detail='Ladestation wird verlassen …';
    this.emit('change');
    signal.throwIfAborted();
    const exit=await this.undockOnOdometry(signal);
    this.pose=null;
    this.resetLocationEvidence();
    this.lastMotion=Date.now();
    job.detail='LiDAR-Lokalisierung nach dem Ausdocken …';
    this.stationaryNavigation=signal;
    this.emit('change');
    try{await this.prepareDock(signal);}
    finally{if(this.stationaryNavigation===signal)this.stationaryNavigation=null;}
    await this.waitForNavigation(signal);
    signal.throwIfAborted();
    if(!this.pose||this.revision!==map.id||this.store.floors().find(row=>row.name===map.floor)?.active!==map.id)return null;
    delete job.detail;
    return exit;
  }

  undock(confirmedStation?:string,odometryOnly=false) {
    const state=this.state();
    if(this.mode!=='remote'||!this.hardwareNavigation||!odometryOnly&&!this.revision||!confirmedStation&&!state.telemetry.charging)
      throw Error('Ausdocken erfordert eine bestätigte Ladeposition und einen verfügbaren Antrieb.');
    if(state.telemetry.battery===null||state.telemetry.battery<17)
      throw Error('Ausdocken gesperrt: mindestens 17 % Akku erforderlich.');
    if(odometryOnly){
      if(!this.hardwareUndock)throw Error('Odometrie-Ausfahrt ist nicht verfügbar.');
      const map=confirmedStation?this.activeMap(this.floor):null;
      if(map&&(map.id!==this.revision||map.annotations.filter(a=>a.kind==='dock'&&a.finalApproach&&a.name===confirmedStation).length!==1))
        throw Error('Bestätigte Ladestation nicht eindeutig auf der aktiven Karte gefunden.');
      return this.startJob('undock',async signal=>{
        const exit=map?await this.departAndLocate(map,signal):await this.undockOnOdometry(signal);
        if(!exit)return {status:'localization required',detail:'Position nach dem Ausdocken nicht bestätigt.'};
        const {distance,angle}=exit;
        return {displacement:distance,detail:`${(distance*100).toFixed(1)} cm rückwärts, ${(angle*180/Math.PI).toFixed(1)}° gewendet.`};
      });
    }
    const map=this.activeMap(this.floor);
    if(map.id!==this.revision)throw Error('Ausdocken erfordert die aktive Karte.');
    const station=confirmedStation?map.annotations.find((a):a is DockStation=>
      a.kind==='dock'&&a.finalApproach===true&&a.name===confirmedStation):undefined;
    if(confirmedStation&&!station)throw Error('Bestätigte Ladestation nicht auf der aktiven Karte gefunden.');
    return this.startJob('undock',async signal=>{
      this.stationaryNavigation=signal;
      try{await this.prepareDock?.(signal,!station);}
      finally{if(this.stationaryNavigation===signal)this.stationaryNavigation=null;}
      signal.throwIfAborted();
      const telemetry=this.state().telemetry;
      if(this.revision!==map.id||!station&&!telemetry.charging)
        throw Error('Ladeposition vor dem Ausdocken verloren.');
      if((telemetry.battery??0)<17)throw Error('Ausdocken gesperrt: mindestens 17 % Akku erforderlich.');
      const drive=this.hardwareNavigation!;
      const powered=await this.dockPower(signal);
      if(!powered)throw Error('Elektrischer Ladekontakt nicht bestätigt.');
      if((this.state().telemetry.battery??0)<17)throw Error('Ausdocken gesperrt: mindestens 17 % Akku erforderlich.');
      let scan=this.liveScan;
      if(station){
        const samples:ScanSample[]=[];
        const until=performance.now()+3500;
        while(samples.length<5&&performance.now()<until){
          const sample=this.liveScan;
          if(sample&&sample.observedAt>(samples.at(-1)?.observedAt??0))samples.push(sample);
          await delay(65,undefined,{signal});
        }
        if(samples.length<5)throw Error('Zu wenige frische LiDAR-Scans am bestätigten Ladepunkt.');
        scan=medianScan(samples);
      }
      const observed=Date.now();
      const start=station&&scan?(this.matchers.get(map.id)??scanMatcher(map.grid))(scan,station.approach)?.pose:this.pose;
      if(!start||station&&(Math.hypot(start.x-station.approach.x,start.y-station.approach.y)>.05||
        Math.abs(wrap(start.heading-station.approach.heading))>.10))
        throw Error('LiDAR bestätigt die angegebene Ladeposition nicht.');
      const lane=dockLaneMap(station?map:this.navigationMap(map),start,scan,observed);
      const exit=station?planDockExit(lane,start):this.dockExit(this.navigationMap(map),start);
      if(!exit)throw Error('Keine geprüfte Ausfahrt.');
      const [retreat]=exit;
      const turn={turn:Math.PI};
      if(!dockExitClear(lane,exitSweep(retreat,withStoppingRoom(turn))))
        throw Error('Ausdocken gesperrt: geplanter Wendeplatz blockiert.');
      if(station){
        if(!dockExitClear(lane,dockEntrySweep(retreat,start)))throw Error('Rückkehr zur Ladestation nicht frei.');
        this.store.set(`dock-lane:${map.id}:${station.name}`,
          lane.grid.cells.flatMap((cell,id)=>cell===0&&map.grid.cells[id]===100?[id]:[]));
        this.pose=start;
      }
      this.job!.route={revision:map.id,points:[start,retreat,exitPose(retreat,turn)]};
      const displacement=await drive(lane,[retreat],signal,false,undefined,false,undefined,true);
      this.dockContact=new DockContact();
      const off=await this.dockPower(signal);
      if(!off||off.current-powered.current<.08||powered.voltage-off.voltage<.05)
        throw Error('Trennung vom Ladekontakt elektrisch nicht eindeutig.');
      const back=this.pose;
      if(!back)throw Error('Position am Wendepunkt verloren.');
      await drive(lane,[exitPose(back,turn)],signal,false,undefined,false,undefined,true);
      if(!this.pose)throw Error('Position nach der Wende verloren.');
      const angle=Math.abs(wrap(this.pose.heading-back.heading))*180/Math.PI;
      return {displacement,detail:`${(displacement*100).toFixed(1)} cm rückwärts, ${angle.toFixed(1)}° gewendet; ${powered.voltage.toFixed(3)} → ${off.voltage.toFixed(3)} V, ${powered.current.toFixed(3)} → ${off.current.toFixed(3)} A.`};
    });
  }

  private startDock(map:Revision,label:string,testDistance?:number,recoveryPose?:Pose,recoveryBackoff=false,waitForRoute=false) {
    if(this.mode==='setup'||!this.simulated&&!this.hardwareNavigation)throw Error('Andocken ist derzeit nicht verfügbar.');
    const stations=map.annotations.filter((a):a is DockStation=>
      a.kind==='dock'&&a.finalApproach===true&&(!label||a.name.toLowerCase()===label.toLowerCase()));
    return this.startJob('dock',async signal=>{
      const status=(detail:string)=>{
        if(signal.aborted)return;
        this.job!.detail=detail;
        this.emit('change');
      };
      if(!stations.length)return {status:'blocked',detail:'Keine Ladestation mit Anfahrpfeil auf dieser Karte.'};
      status('Antrieb und LiDAR für die Ladefahrt vorbereiten …');
      this.stationaryNavigation=signal;
      try{await this.prepareDock?.(signal,!recoveryPose);}
      finally{if(this.stationaryNavigation===signal)this.stationaryNavigation=null;}
      signal.throwIfAborted();
      if((!this.pose&&!recoveryPose)||this.revision!==map.id||this.store.floors().find(row=>row.name===map.floor)?.active!==map.id)
        return {status:'localization required',detail:'Roboter nicht auf der Karte der Ladestation lokalisiert.'};
      if(recoveryPose){
        const station=stations.length===1?stations[0]:undefined;
        const heading=station?wrap(station.approach.heading-recoveryPose.heading):0;
        const checkedPose=Math.abs(heading)>2.8?exitPose(recoveryPose,{turn:heading}):recoveryPose;
        const relative=station&&relativeToDock(station.approach,checkedPose);
        if(!station||!relative||this.store.setting(`dock-lane:${map.id}:${station.name}`,null)===null||
          relative.x<(Math.abs(heading)>2.8?-.55:-.14)||relative.x>-.02||Math.abs(relative.y)>.025||Math.abs(relative.heading)>.09)
          throw Error('Bergungsposition liegt nicht auf der bestätigten Anfahrt.');
        this.pose=recoveryPose;
      }
       const poseBeforeRoute=this.pose;
       const nearRecording=this.hardwareNavigation&&poseBeforeRoute&&stations.some(station=>station.recording&&
         Math.hypot(poseBeforeRoute.x-station.recording.start.x,poseBeforeRoute.y-station.recording.start.y)<=.26);
       if(waitForRoute&&!nearRecording)await this.waitForNavigationRoute({revision:map.id,name:label},signal);
       const origin=this.pose!;
      const activeMap=recoveryPose?map:this.navigationMap(map);
      if(!testDistance&&this.state().telemetry.charging){
        if(stations.some(s=>Math.hypot(s.approach.x-origin.x,s.approach.y-origin.y)<.06&&
          Math.abs(wrap(origin.heading-s.approach.heading))<.15)){
          this.parkDockLidar?.();
          return {detail:'Ladekontakt bereits bestätigt.',displacement:0};
        }
        throw Error('Ladekontakt bereits vorhanden. Position der Ladestation prüfen.');
      }
      // Try the closest station first, skipping any whose route or final approach is blocked.
      const nearest=stations.map(station=>({station,distance:Math.hypot(station.approach.x-origin.x,station.approach.y-origin.y)}))
        .sort((a,b)=>a.distance-b.distance);
      let chosen:(ReturnType<Robot['dockPath']>&{station:(typeof stations)[number];turn?:Pose})|undefined;
      for(const {station} of nearest){
        try{
          if(!station.recording&&!testDistance&&this.hardwareNavigation&&!this.simulated){
            const delta=wrap(station.approach.heading-origin.heading);
            const turn=exitPose(origin,{turn:delta});
            const relative=relativeToDock(station.approach,turn);
            if(Math.abs(delta)>2.8&&relative.x>=-(recoveryPose?.55:.44)&&relative.x<=-.36&&Math.abs(relative.y)<.035){
              chosen={...this.dockPath(activeMap,turn,station),station,turn};
              break;
            }
          }
          chosen={...this.dockPath(activeMap,origin,station),station};
          break;
        }catch(error){if((station.corner||station.recording)&&nearest.length===1)throw error;}
      }
      if(!chosen)return {status:'blocked',detail:'Keine Ladestation mit freier, erreichbarer Anfahrt.'};
      const {entry,target,path,station}=chosen;
      const {corner}=station;
      if(station.recording){
        const recording=station.recording;
        if(!this.replayDockRecording)throw Error('Wiedergabe der Andockfahrt ist nicht verfügbar.');
        const trace=recording.trace.map(sample=>sample.pose);
         let distance=0;
         const attempts=20;
         const contactLimit=5;
         let contactAttempts=0;
         const deadline=AbortSignal.timeout(600_000);
         const approachSignal=AbortSignal.any([signal,deadline]);
         for(let attempt=1;attempt<=attempts;attempt++){
           if(deadline.aborted)throw Error('Andocken: Zeitlimit von 10 Minuten erreicht.');
           await this.waitForNavigation(approachSignal);
           approachSignal.throwIfAborted();
          const pose=this.pose;
          if(!pose||this.revision!==map.id)throw Error('Position am Startpunkt nicht verfügbar.');
          const live=attempt===1?activeMap:this.navigationMap(map);
           let approachPath:Pose[]=[];
            let failure=attempt===1?chosen.failure:undefined;
           try{
             approachPath=attempt===1?path:atDockRecordingStart(pose,entry)?[]:this.navigationPath(live,pose,entry,null);
           }catch(error){
             if(!(error instanceof Error)||error.message!=='Kein erreichbarer Weg zum Ziel')throw error;
             failure={goal:entry,error};
           }
          this.job!.route={revision:map.id,points:[pose,...approachPath,...trace]};
          status(attempt===1?`Zum Startpunkt: ${station.name}`:`Startpunkt und Ausrichtung korrigieren · Versuch ${attempt} von ${attempts}`);
           if(approachPath.length||failure)
              distance+=await this.hardwareNavigation!(live,approachPath,approachSignal,true,failure,false,undefined,false,undefined,false,false,true);
          if(!this.pose||!atDockRecordingStart(this.pose,entry)){
            // Let the stationary LiDAR estimate settle before planning another turn.
            await delay(800,undefined,{signal:approachSignal});
            continue;
          }
           const baseline=await this.dockPower(approachSignal);
          if(!baseline)throw Error('Strommessung vor dem Andocken fehlt.');
           status(`Aufgezeichnete Andockfahrt · Versuch ${contactAttempts+1} von ${contactLimit}`);
          let approach:number;
          try{
             approach=await this.replayDockRecording(map,recording,approachSignal,()=>{
              const sample=this.power;
              return !!sample&&sample.observedAt>baseline.observedAt&&Date.now()-sample.observedAt<600&&
                possibleDockContact(sample,baseline,this.chargingSettings);
            });
           }catch(error){
             if(error instanceof DockStartMissed)continue;
             if(error instanceof Error&&error.message==='Motorbefehl nicht bestätigt.'&&this.pose&&
               Math.hypot(this.pose.x-target.x,this.pose.y-target.y)<.04){
               status('Antrieb gestoppt: Ladekontakt prüfen …');
               if(await this.dockPower(approachSignal,true,baseline)){
                 this.parkDockLidar?.();
                 return {detail:'Ladekontakt nach Antriebsstopp bestätigt.',displacement:distance+Math.hypot(entry.x-this.pose.x,entry.y-this.pose.y)};
               }
             }
             throw error;
          }
           distance+=approach;
           contactAttempts++;
           status(`Ladekontakt prüfen · Versuch ${contactAttempts} von ${contactLimit}`);
           let contact=await this.dockPower(approachSignal,true,baseline);
           const start=this.pose;
           const quiet=this.power;
           if(!contact&&start&&quiet&&quiet.current>=.25&&Date.now()-quiet.observedAt<600&&
             !this.dockContact.connected&&Math.hypot(start.x-target.x,start.y-target.y)<.015&&
             Math.abs(wrap(start.heading-target.heading))<.07){
             // One short straight seating stroke before retreat. The replay
             // stops 4 mm before its target, with additional wheel coast.
             // Contact verification parked the LiDAR. ROS requires fresh
             // ranges for each subsequent dock-drive command.
             await this.prepareDock?.(approachSignal);
             const loaded=await this.dockPower(approachSignal);
             if(!loaded||loaded.current<.25||this.dockContact.connected)throw Error('Stromversorgung vor dem Nachrücken nicht eindeutig.');
             const tip={...start,x:start.x+.029*Math.cos(start.heading),y:start.y+.029*Math.sin(start.heading)};
             status('Kein Kontakt: gerade bis zum Ladekontakt nachrücken …');
             const until=performance.now()+900;
             let stopped:Error|undefined;
             try{
               distance+=await this.replayDockRecording(map,{start,steps:[],trace:[{ms:0,pose:start},{ms:725,pose:tip}]},
                 approachSignal,()=>{
                   const sample=this.power;
                   return performance.now()>=until||!sample||Date.now()-sample.observedAt>=600||
                     sample.observedAt>loaded.observedAt&&possibleDockContact(sample,loaded,this.chargingSettings);
                 });
             }catch(error){
               if(!(error instanceof Error)||error.message!=='Motorbefehl nicht bestätigt.')throw error;
               stopped=error;
               if(this.pose)distance+=Math.hypot(this.pose.x-start.x,this.pose.y-start.y);
             }
             status('Ladekontakt nach dem Nachrücken prüfen …');
             contact=await this.dockPower(approachSignal,true,baseline);
             if(stopped&&!contact)throw stopped;
           }
           if(contact){
             this.parkDockLidar?.();
             return {detail:'Ladekontakt bestätigt.',displacement:distance};
           }
           console.info(`Andocken: kein bestätigter Ladekontakt nach Versuch ${contactAttempts}/${contactLimit}`);
           if(contactAttempts===contactLimit)throw Error(`Nach ${contactLimit} Andockfahrten kein bestätigter Ladekontakt.`);
           const stopped=this.pose;
           if(this.hardwareUndock&&this.prepareDock&&stopped&&this.revision===map.id&&
             Math.hypot(stopped.x-target.x,stopped.y-target.y)<.045&&Math.abs(wrap(stopped.heading-target.heading))<.15&&
             !this.dockContact.connected&&this.power&&this.power.current>=.25&&Date.now()-this.power.observedAt<600&&
             (this.state().telemetry.battery??0)>=17){
             status('Kein Kontakt: aus der Station zurückfahren und neu ausrichten …');
             distance+=(await this.undockOnOdometry(approachSignal)).distance;
             await this.prepareDock(approachSignal);
             await delay(1800,undefined,{signal:approachSignal});
             // Facing away after the U-turn, make room for a new approach
             // instead of pivoting again beside the station.
             const away=this.pose;
             if(away&&this.revision===map.id&&Math.cos(away.heading-entry.heading)<-.7){
               const fresh=this.navigationMap(map);
               for(const angle of [0,.2,-.2,.35,-.35]){
                 const staging=dockPose({...entry,heading:entry.heading+angle},-.48);
                 if(!segmentFree(fresh,staging,staging,.06)||!segmentFree(fresh,away,staging)||
                   !segmentFree(fresh,staging,entry))continue;
                 status('Platz zum Wenden: erneut auf die Anfahrt ausrichten …');
                 distance+=await this.hardwareNavigation!(fresh,[staging],approachSignal,false);
                 break;
               }
             }
             continue;
           }
           status('Kein Ladekontakt: LiDAR aufwecken und zum Startpunkt zurücksetzen …');
           await this.prepareDock?.(approachSignal);
           approachSignal.throwIfAborted();
           const end=this.pose;
           if(!end||this.revision!==map.id)throw Error('Andocken: Position für den Rückweg fehlt.');
           const observed=dockLaneMap(this.navigationMap(map),end,this.liveScan);
           const lane=Math.hypot(end.x-target.x,end.y-target.y)<.06&&Math.abs(wrap(end.heading-target.heading))<.12
             ?dockRetryLane(observed,end):observed;
           const retreat=planDockExit(lane,end);
           if(retreat){
             this.job!.route={revision:map.id,points:[end,...retreat]};
             this.emit('change');
             distance+=await this.hardwareNavigation!(lane,retreat,approachSignal,false,undefined,false,undefined,true);
           }
         }
         throw Error(`Andockfahrt nach ${attempts} Anlaufversuchen beendet (${contactAttempts} vollständige Andockfahrten ohne bestätigten Ladekontakt).`);
      }
      const exact=this.store.setting(`dock-lane:${map.id}:${station.name}`,null)!==null;
      const drive=(points:Pose[],straight=false,leg?:DockLeg,contactSeen?:()=>boolean)=>this.hardwareNavigation&&!this.simulated
        ?this.hardwareNavigation(straight?this.taughtStraightLane(recoveryPose?map:this.navigationMap(map),station.name):this.navigationMap(map),
          points,signal,!straight,undefined,straight,leg,false,contactSeen,straight&&exact)
        :this.follow(map,points,signal,straight);
      let displacement=0;
      if(recoveryPose&&recoveryBackoff){
        const retreat=dockPose(recoveryPose,-.025);
        status('Kurze Rückfahrt zum Lösen aus der Führung …');
        this.pose=recoveryPose;
        await drive([retreat],true);
        if(!this.pose)throw Error('Position nach der kurzen Rückfahrt verloren.');
        recoveryPose=this.pose;
      }
      if(testDistance){
        const scan=this.liveScan;
        const fix=corner&&scan&&measureDock(corner,scan);
        if(!corner||!fix||path.length||Math.hypot(fix.x,fix.y)>.012||Math.abs(fix.heading)>.06||
          Math.hypot(origin.x-target.x,origin.y-target.y)>.05||!this.state().telemetry.charging)
          throw Error('Startposition am eingelernten Ladekontakt nicht bestätigt.');
        const powered=await this.dockPower(signal);
        if(!powered||!this.state().telemetry.charging)throw Error('Ladekontakt vor der Testfahrt verloren.');
        const retreat=dockPose(target,-testDistance);
        this.job!.route={revision:map.id,points:[origin,retreat,target]};
        status(`Test: ${Math.round(100*testDistance)} cm langsam rückwärts`);
        displacement=await drive([retreat],true,{reference:corner,reverse:true,distance:testDistance});
        signal.throwIfAborted();
        this.dockContact=new DockContact();
        status('Test: Ladekontakt getrennt, Strom und Spannung prüfen …');
        const off=await this.dockPower(signal);
        if(!off||off.current-powered.current<.08||powered.voltage-off.voltage<.05)
          throw Error('Trennung vom Ladekontakt elektrisch nicht eindeutig. Test gestoppt.');
      }
      if(!this.pose)throw Error('Position vor dem Andocken verloren.');
      if(chosen.turn){
        status('Am Wendepunkt zur Ladestation ausrichten …');
        if(recoveryPose)this.pose=recoveryPose;
        await this.hardwareNavigation!(this.taughtStraightLane(recoveryPose?map:this.navigationMap(map),station.name),
          [chosen.turn],signal,false,undefined,false,undefined,true,undefined,false,!!recoveryPose);
        if(recoveryPose)recoveryPose=this.pose??undefined;
      }
      this.job!.route={revision:map.id,points:[this.pose,...path,target]};
      if(path.length){
        status(`Zum Beginn des Anfahrpfeils: ${station.name}`);
        displacement+=await drive(path);
      }
      // A learned corner has only one approach per request. Never reverse
      // automatically in the bay on an uncertain electrical measurement.
      const attempts=corner||exact?1:2;
      for(let attempt=1;attempt<=attempts;attempt++){
        await this.waitForNavigation(signal);
        signal.throwIfAborted();
        const approachPose=recoveryPose??this.pose;
        if(!approachPose||(!corner||path.length)&&Math.hypot(approachPose.x-entry.x,approachPose.y-entry.y)>.05||
          Math.abs(wrap(approachPose.heading-entry.heading))>.15)throw Error('Start des Anfahrpfeils nicht genau genug erreicht.');
        const baseline=this.simulated?null:await this.dockPower(signal);
        await this.waitForNavigation(signal);
        signal.throwIfAborted();
        const remaining=Math.round(100*Math.hypot(target.x-approachPose.x,target.y-approachPose.y));
        status(corner?'Langsam entlang der Wand zum Ladekontakt …':`Letzte ${remaining} cm vorwärts · Versuch ${attempt} von ${attempts}`);
        const contactSeen=baseline?()=>{
          const sample=this.power;
          return !!sample&&sample.observedAt>baseline.observedAt&&Date.now()-sample.observedAt<600&&
            possibleDockContact(sample,baseline,this.chargingSettings);
        }:undefined;
        if(recoveryPose)this.pose=recoveryPose;
         let visibilityStop:DockVisibilityStop|undefined;
         try {
           displacement+=await drive([target],true,corner?{reference:corner,reverse:false,contactSeen}:undefined,contactSeen);
         } catch(error) {
           if(!(error instanceof DockVisibilityStop))throw error;
           visibilityStop=error;
           displacement+=error.displacement;
         }
        status('Ladekontakt wird über Strom und Spannung geprüft …');
        if(this.simulated){
          if(!this.charging) this.emit('dock-contact');
          this.charging=true;
          return {detail:'Ladekontakt in der Simulation bestätigt.',displacement};
        }
        const contact=baseline&&await this.dockPower(signal,true,baseline);
        if(contact){
          if(corner&&this.pose&&this.revision===map.id)this.pose={...target,heading:this.pose.heading};
          this.parkDockLidar?.();
          return {detail:`Ladekontakt bestätigt: ${baseline.voltage.toFixed(3)} → ${contact.voltage.toFixed(3)} V, ${baseline.current.toFixed(3)} → ${contact.current.toFixed(3)} A.`,displacement};
        }
         if(visibilityStop){
           this.dockingCancelled=true;
           return {status:'blocked',detail:`${visibilityStop.message}. Kein stabiler Ladekontakt bestätigt.`,displacement};
         }
         if(attempt===attempts)break;
        await this.waitForNavigation(signal);
        signal.throwIfAborted();
        await this.prepareDock?.(signal);
        status('Kein Ladekontakt. Zurück zum Pfeilanfang für einen neuen Versuch …');
        displacement+=await drive([entry],true);
      }
      this.dockingCancelled=true;
      return {status:'blocked',detail:'Kein stabiler Ladekontakt bestätigt. Bitte Station und Kontakte prüfen.',displacement};
    });
  }

  deleteMap(floor:string) {
    const deleted=this.store.deleteMap(floor);
    if(this.floor===floor||this.revision&&deleted.has(this.revision)){
      this.floor=null;
      this.revision=null;
      this.pose=null;
      this.navigationLive=null;
      this.navigationLivePose=null;
    }
    if(this.localizationFloor===floor)this.localizationFloor=null;
    if(this.locationMap&&deleted.has(this.locationMap.id))this.locationMap=null;
    if(this.lastKnownPose&&deleted.has(this.lastKnownPose.revision))this.lastKnownPose=null;
    if(this.previousMatch&&deleted.has(this.previousMatch.id))this.previousMatch=null;
    for(const id of deleted)this.matchers.delete(id);
    for(const [id,proposal] of this.proposals)if(deleted.has(proposal.revision))this.proposals.delete(id);
    for(const [id,pending] of this.poiDeletions)if(deleted.has(pending.revision))this.poiDeletions.delete(id);
    this.mapUpdates++;
    this.emit('change');
  }

  async learnDock(revision:string,label:string,replace:boolean,readWheels:()=>WheelSample|null,poseOnly=false) {
    if(this.simulated||!this.prepareDock||this.mode!=='remote'||this.work||this.lease)
      throw Error('Einlernen braucht den stillstehenden Roboter im Fernsteuerungsmodus.');
    const map=this.activeMap(this.floor);
    if(this.revision!==revision||map.id!==revision)throw Error('Die angezeigte Karte ist nicht mehr aktiv.');
    const existing=map.annotations.filter(a=>a.name.toLowerCase()===label.toLowerCase());
    if(replace?existing.length!==1||existing[0].kind!=='dock':existing.length>0)
      throw Error(replace?'Ladestation nicht eindeutig gefunden.':'Dieser Name ist bereits vergeben.');
    if(!replace&&map.annotations.length>=500)throw Error('Die Karte enthält bereits 500 Einträge.');
    const controller=new AbortController();
    this.work=controller;
    const {signal}=controller;
    try {
      await this.prepareDock(signal);
      signal.throwIfAborted();
      const start=readWheels(),motion=this.lastMotion;
      const anchor=this.pose;
      const until=performance.now()+10_000;
      const scans:ScanSample[]=[],poses:Pose[]=[];
      const match=this.matchers.get(map.id)??scanMatcher(map.grid);
      // Spread the independent global fixes out: the Pi must keep polling
      // the power monitor, IMU and encoders throughout registration.
      while(performance.now()<until) {
        signal.throwIfAborted();
        const w=readWheels(),scan=this.liveScan;
        if(!start||!w||w.pose?.segment!==start.pose?.segment||start.left!==w.left||start.right!==w.right||
          !w.motorDuty?.every(d=>d===0)||this.lastMotion!==motion||this.mode!=='remote'||this.revision!==map.id)
          throw Error('Einlernen abgebrochen. Roboter während der Messung am Ladekontakt stehen lassen.');
        if(!w.velocityMode)throw Error('Die Ladestation in der Ecke benötigt geregelte Radgeschwindigkeiten.');
        if(scan&&!navigationFault(w,scan)&&this.pose&&this.power&&!this.powerMoving&&
          this.power.observedAt>this.lastLoadSwitchSample&&Date.now()-this.power.observedAt<600&&
          this.dockContact.connected&&scan.observedAt>(scans.at(-1)?.observedAt??0)){
          if(scans.length%2===0){
             const fix=match(scan,anchor??undefined);
             if(fix&&(!anchor||sameLocation(anchor,fix.pose)))poses.push(fix.pose);
          }
          scans.push(scan);
          if(scans.length>=13&&scans.at(-1)!.observedAt-scans[0].observedAt>=1800)break;
        }else if(!this.dockContact.connected||!this.pose){
          scans.length=poses.length=0;
        }
        await delay(65,undefined,{signal});
      }
      if(scans.length<13||!this.pose||!this.state().telemetry.charging||Date.now()-scans.at(-1)!.observedAt>600)
        throw Error('Kein stabiler Ladekontakt oder keine eindeutige Position. Ladeanzeige und LiDAR prüfen.');
      const tip=consensusPose(poses);
      if(!sameLocation(tip,this.pose)||this.activeMap(this.floor).id!==revision)
        throw Error('Aktive Karte oder Roboterposition hat sich geändert.');
      const lane=poseOnly?dockLaneMap(map,tip,medianScan(scans)):map;
      if(poseOnly&&!dockExitClear(lane,dockEntrySweep(dockPose(tip,-.40),tip)))
        throw Error('Gerade 40-cm-Anfahrt auf der Karte nicht frei.');
      const corner=poseOnly?undefined:learnCorner(map,tip,scans);
      const station:DockStation={kind:'dock',name:label,approach:tip,finalApproach:true,corner};
      const annotations=replace?map.annotations.map(a=>a===existing[0]?station:a):[...map.annotations,station];
      this.pose=tip;
      const updatedRevision=this.updatePlaces(map,annotations);
      if(poseOnly)this.store.set(`dock-lane:${updatedRevision}:${label}`,
        lane.grid.cells.flatMap((cell,id)=>cell===0&&map.grid.cells[id]===100?[id]:[]));
      return {revision:updatedRevision,station};
    } finally {
      if(this.work===controller)this.work=null;
    }
  }

  saveRecordedDock(revision:string,label:string,replace:boolean,recording:DockRecording){
    const map=this.activeMap(this.floor);
    if(this.mode!=='remote'||this.work||this.lease||map.id!==revision)
      throw Error('Zum Speichern muss die Karte der Aufnahme noch aktiv sein.');
    const existing=map.annotations.filter(a=>a.name.toLowerCase()===label.toLowerCase());
    if(replace?existing.length!==1||existing[0].kind!=='dock':existing.length>0)
      throw Error('Name der Ladestation ist bereits vergeben oder nicht eindeutig.');
    if(!replace&&map.annotations.length>=500)throw Error('Die Karte enthält bereits 500 Einträge.');
    const sweep=recording.trace.flatMap(({pose},index)=>index?dockEntrySweep(recording.trace[index-1].pose,pose).slice(1):[pose]);
    if(sweep.some(pose=>protectedPoint(map,pose)))throw Error('Die aufgezeichnete Fahrspur berührt eine Sperrzone.');
    const station:DockStation={kind:'dock',name:label,approach:recording.trace.at(-1)!.pose,finalApproach:true,recording};
    const annotations=replace?map.annotations.map(a=>a===existing[0]?station:a):[...map.annotations,station];
    return {revision:this.updatePlaces(map,annotations),station};
  }

  select(floor:string) {
    const row=this.store.floors().find(row=>row.name===floor);
    if(!row) throw new Error('Unknown floor');
    this.stop('Floor changed');
    this.navigationLive=null;
    this.navigationLivePose=null;
    this.floor=floor;
    this.revision=row.active;
    this.mapUpdates++;
    this.localizationFloor=floor;
    this.previousMatch=null;
    this.store.set('selectedFloor',floor);
    this.pose=null;
  }

  startSetup(floor:string,extension?:{base:Revision;start:Pose}) {
    if(!this.simulated&&!this.liveScan) throw new Error('Map capture unavailable: a live LiDAR scan is required');
    if(!this.store.floors().some(row=>row.name===floor)) throw new Error('Unknown floor');
    this.setMode('setup');
    this.setupFloor=floor;
    this.setupExtension=extension?{...extension,reference:this.simulated?extension.start:null}:null;
    if(this.simulated) {
      const world=demoGrid();
      this.setupSimulation={world,grid:{...world,cells:world.cells.map(()=>-1)},pose:extension?{...extension.start}:{x:0,y:0,heading:0},lastScan:0};
      this.scanSimulation();
    }
    this.emit('change');
  }

  saveSetup(textures: (MapTexture&{jpeg:Buffer})[]=[]){
    if(this.mode!=='setup'||!this.setupFloor) throw new Error('No mapping session');
    this.scanSimulation();
    const grid=this.setupMeasurement();
    if(!grid) throw new Error('Warte, bis eine SLAM-Karte verfügbar ist.');
    const extension=this.setupExtension;
    let draft;
    if(extension) {
      const alignment=this.setupAlignment();
      if(!alignment) throw new Error('Warte, bis die SLAM-Startposition verfügbar ist.');
      const merged=extendGrid(extension.base.grid,grid,alignment);
      if(!merged.changed) throw new Error('Die Aufnahme zeigt noch keine Änderungen an der Karte.');
      draft=this.store.saveDraft(this.setupFloor,merged.grid,extension.base.annotations,extension.base.id,textures);
    } else {
      draft=this.store.saveDraft(this.setupFloor,grid,[],undefined,textures);
    }
    this.setMode('remote');
    return draft;
  }

  drive(owner:string,linear:number,angular:number) {
    if(!this.simulated||this.mode==='autonomous'||this.work) throw new Error('Manual drive unavailable');
    if(this.lease&&this.lease.owner!==owner&&this.lease.until>performance.now()) throw new Error('Another controller holds the lease');
    if(linear===0&&angular===0) { this.release(owner); return; }
    if(!this.lease&&(linear||angular))this.dockActivity();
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

  private safeSegment(map:Revision,from:Pick<Pose,'x'|'y'>,to:Pick<Pose,'x'|'y'>) {
    return segmentFree(map,from,to);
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
      if(this.work===controller) {
        this.work=null;
        this.emit('change');
      }
    });
    return job;
  }

  private async follow(map:Revision,path:Pose[],signal:AbortSignal,dockStraight=false) {
    let displacement=0;
    for(const target of path) {
      if(signal.aborted) return displacement;
      if(!this.pose||!(dockStraight?dockSegmentFree(map,this.pose,target):this.safeSegment(map,this.pose,target)))
        throw new Error('Path intersects unavailable space');
      const initial=this.pose;
      const length=Math.hypot(target.x-initial.x,target.y-initial.y);
      const turn=wrap(target.heading-initial.heading);
      const steps=Math.max(1,Math.ceil(length/.04),Math.ceil(Math.abs(turn)/.15));
      for(let i=1;i<=steps;i++) {
        await new Promise(resolve=>setTimeout(resolve,35));
        if(this.job?.status==='paused') await this.waitForNavigation(signal);
        if(signal.aborted) return displacement;
        this.pose={x:initial.x+(target.x-initial.x)*i/steps,y:initial.y+(target.y-initial.y)*i/steps,heading:wrap(initial.heading+turn*i/steps)};
        displacement+=length/steps;
      }
    }
    return displacement;
  }

  private navigationPath(map:Revision,origin:Pose,exact:Pose|null,poi:Extract<Annotation,{kind:'poi'}>|null,savedPose=false) {
    if(!this.simulated&&exact){
      const preferred=corridor(map,origin,exact);
      if(preferred)return preferred;
    }
    const path=route(map,origin,p=>poi?Math.hypot(p.x-poi.center.x,p.y-poi.center.y)<=poi.radius:
      Math.hypot(p.x-exact!.x,p.y-exact!.y)<=map.grid.resolution*Math.SQRT1_2);
    if(!path) {
      const nearby=savedPose&&!this.simulated&&exact?this.nearbySavedPosePath(map,origin,exact):undefined;
      if(nearby)return nearby;
      throw new Error('Kein erreichbarer Weg zum Ziel');
    }
    if(exact) {
      if(!this.safeSegment(map,path.at(-1)??origin,exact)) throw new Error('Ziel liegt außerhalb der befahrbaren Fläche');
      path.push(exact);
    }
    return this.simulated?path:smoothPath(map,origin,path);
  }

  private dockExit(map:Revision,origin:Pose) {
    if(this.simulated)return null;
    const stations=map.annotations.filter(station=>station.kind==='dock'&&station.finalApproach&&
      Math.hypot(station.approach.x-origin.x,station.approach.y-origin.y)<=.075&&
      Math.abs(wrap(station.approach.heading-origin.heading))<=.20);
    if(!stations.length&&!this.state().telemetry.charging)return null;
    if(stations.length!==1)throw Error('Ausfahrt gestoppt: Ladestation nicht eindeutig lokalisiert.');
    const exit=planDockExit(dockLaneMap(map,origin,this.liveScan),origin);
    if(!exit)throw Error('Ausfahrt gestoppt: 40 cm gerade rückwärts nicht frei.');
    return exit;
  }

  private nearbySavedPosePath(map:Revision,origin:Pose,goal:Pose) {
    const grid=navigationGrid(map),id=grid.cell(goal);
    if(mapCell(map.grid,goal)!==0||grid.free(id)||
      map.annotations.some(zone=>zone.kind==='keep-out'&&inside(goal,zone.vertices))) return;
    const tolerance=.12;
    const {width,height,resolution}=map.grid;
    const col=id%width,row=Math.floor(id/width),radius=Math.ceil(tolerance/resolution);
    const candidates:{pose:Pose;distance:number}[]=[];
    for(let y=Math.max(0,row-radius);y<=Math.min(height-1,row+radius);y++){
      for(let x=Math.max(0,col-radius);x<=Math.min(width-1,col+radius);x++){
        const index=y*width+x;
        const pose={...grid.center(index),heading:goal.heading};
        const distance=Math.hypot(pose.x-goal.x,pose.y-goal.y);
        if(distance<=tolerance&&grid.free(index))candidates.push({pose,distance});
      }
    }
    candidates.sort((a,b)=>a.distance-b.distance);
    for(const {pose} of candidates){
      const path=corridor(map,origin,pose);
      if(path)return path;
    }
  }

  private async waitForNavigationRoute(destination:{revision:string}&({name:string}|{x:number;y:number}),signal:AbortSignal) {
    const deadline=AbortSignal.timeout(600_000);
    const waiting=AbortSignal.any([signal,deadline]);
    this.job!.detail='Warte auf einen freien Weg · automatischer Start';
    this.stationaryNavigation=waiting;
    this.emit('change');
    try{
      for(;;){
        await this.waitForNavigation(waiting);
        waiting.throwIfAborted();
        if(this.pose&&(this.simulated||this.liveScan)){
          try{
            this.previewNavigation(destination);
            delete this.job!.detail;
            this.emit('change');
            return;
          }catch(error){
            if(!(error instanceof Error)||error.message!=='Kein erreichbarer Weg zum Ziel')throw error;
          }
        }
        await delay(3000,undefined,{signal:waiting});
      }
    }catch(error){
      if(deadline.aborted&&!signal.aborted)throw Error('Nach 10 Minuten kein freier Weg. Die Fahrt wurde nicht gestartet.');
      throw error;
    }finally{
      if(this.stationaryNavigation===waiting)this.stationaryNavigation=null;
    }
  }

  previewNavigation(body:unknown) {
    const saved=schemas['navigate-to'].safeParse(body);
    const destination=saved.success?saved.data:schemas['navigate-point'].parse(body);
    const {revision}=destination;
    if(this.dockDeparture)throw Error('Route wird erst nach dem Ausdocken und der Lokalisierung berechnet.');
    if(!revision||!this.pose||this.revision!==revision) throw new Error('Auf dieser Karte ist der Roboter nicht lokalisiert');
    const map=this.navigationMap(this.store.revision(revision));
    if(this.store.floors().find(row=>row.name===map.floor)?.active!==map.id) throw new Error('Die aktive Karte wurde geändert');
    let goal:Pose;
    if('name' in destination){
      const matches=map.annotations.filter(a=>(a.kind==='pose'||a.kind==='dock'&&a.finalApproach)&&a.name.toLowerCase()===destination.name.toLowerCase());
      const place=matches[0];
      if(matches.length===1&&place.kind==='dock'){
        const {path,target}=this.dockPath(map,this.pose,place);
        return {revision,points:[this.pose,...carpetPlan(map,this.pose,path),...(place.recording?.trace.map(sample=>sample.pose)??[target])]};
      }
      if(matches.length!==1||place.kind!=='pose')throw Error('Gespeicherte Position nicht eindeutig gefunden');
      goal=place.pose;
    }else{
      goal={x:destination.x,y:destination.y,heading:this.pose.heading};
    }
    const exit=this.dockExit(map,this.pose)??[];
    const start=exit.at(-1)??this.pose;
    const planningMap=exit.length?dockLaneMap(map,this.pose,this.liveScan):map;
    const path=this.navigationPath(planningMap,start,goal,null,saved.success);
    return {revision,points:[this.pose,...exit,...carpetPlan(planningMap,start,path)]};
  }

  private activeMap(floor:string|null) {
    const floors=this.store.floors().filter(row=>row.active);
    const row=floor?floors.find(row=>row.name.toLowerCase()===floor.toLowerCase()):floors.length===1?floors[0]:null;
    if(!row?.active) throw new Error('Specify a floor with an active map');
    return this.store.revision(row.active);
  }

  private updatePlaces(map:Revision,annotations:Annotation[]) {
    if(this.navigating) throw new Error('Stop navigation before changing places');
    const updated=this.store.annotate(map.id,annotations);
    this.store.activate(map.floor,updated.id);
    this.mapUpdates++;
    if(this.revision===map.id) {
      this.revision=updated.id;
      if(this.lastKnownPose?.revision===map.id)this.lastKnownPose={...this.lastKnownPose,revision:updated.id};
      this.locationMap=updated;
    }
    for(const [id,pending] of this.poiDeletions) if(pending.revision===map.id) this.poiDeletions.delete(id);
    this.emit('change');
    return updated.id;
  }

  editMap(base:Revision,grid:Grid,annotations:Annotation[]) {
    const active=this.store.floors().find(row=>row.name===base.floor)?.active===base.id;
    if(active&&(this.work||this.lease||this.mode==='setup')) {
      throw new Error('Vor dem Bearbeiten der aktiven Karte die Fahrt oder Kartenaufnahme beenden');
    }
    // An unchanged marker keeps its original server-side measurement even
    // across a rename. Moving the tip or changing the arrow invalidates it.
    const entries=annotations.map(a=>{
      if(a.kind!=='dock')return a;
      const {corner:ignored,recording:ignoredRecording,...drawn}=a;
      const original=base.annotations.find((e):e is DockStation=>e.kind==='dock'&&
        e.approach.x===a.approach.x&&e.approach.y===a.approach.y&&e.approach.heading===a.approach.heading);
      if(original?.recording&&a.finalApproach)return {...drawn,recording:original.recording};
      if(!original?.corner||!a.finalApproach)return drawn;
      const corner=original.corner;
      return {...drawn,corner:{...corner,edgeCells:corner.edgeCells.filter(i=>grid.cells[i]===100)}};
    });
    const updated=this.store.saveDraft(base.floor,grid,entries,base.id);
    if(active) {
      this.store.activate(base.floor,updated.id);
      this.matchers.delete(base.id);
      this.previousMatch=null;
      this.navigationLive=null;
      this.navigationLivePose=null;
      if(this.revision===base.id) {
        this.revision=updated.id;
        if(this.pose)this.lastKnownPose={revision:updated.id,pose:{...this.pose}};
        this.locationMap=updated;
      }
      for(const [id,pending] of this.poiDeletions) if(pending.revision===base.id) this.poiDeletions.delete(id);
      this.mapUpdates++;
      this.emit('change');
    }
    return updated;
  }

  confirmPoiDeletion(id:string,approve:boolean) {
    const pending=this.poiDeletions.get(id);
    if(!pending) throw new Error('Unknown deletion request');
    if(approve) {
      const map=this.activeMap(pending.floor);
      if(map.id!==pending.revision) throw new Error('The active map changed; request deletion again');
      this.updatePlaces(map,map.annotations.filter(a=>a.kind!=='poi'||a.name!==pending.name));
    }
    this.poiDeletions.delete(id);
    this.emit('change');
    return {status:approve?'deleted':'dismissed'};
  }

  gesture?: (args:ReturnType<typeof schemas.gesture.parse>,signal?:AbortSignal)=>Promise<unknown>;
  teachMovement?: (args:ReturnType<typeof schemas['teach-movement']['parse']>)=>unknown;
  rememberHardwareMovement?: (name:string,replace:boolean)=>unknown;
  replayHardwareMovement?: (name:string,signal?:AbortSignal)=>Promise<unknown>;
  listHardwareMovements?: ()=>unknown;
  editHardwareMovement?: (args:ReturnType<typeof schemas['edit-movement']['parse']>)=>unknown;

  command(tool:ToolName,body:unknown,signal?:AbortSignal):unknown {
    const args=schemas[tool].parse(body) as Record<string,unknown>;
    const label=String(args.name??'');
    const current=this.revision?this.store.revision(this.revision):null;
    if((tool==='remember-position'||tool==='navigate-to')&&args.revision&&args.revision!==current?.id)
      throw new Error('Die angezeigte Karte ist nicht mehr aktiv.');
    switch(tool) {
      case 'teach-movement':
        if(!this.teachMovement)throw Error('Bewegungsaufnahme benötigt den echten Roboter.');
        return this.teachMovement(schemas['teach-movement'].parse(body));
      case 'edit-movement':
        if(!this.editHardwareMovement)throw Error('Bewegungsverwaltung benötigt den echten Roboter.');
        return this.editHardwareMovement(schemas['edit-movement'].parse(body));
      case 'replay-movement':
        if(this.replayHardwareMovement)return this.replayHardwareMovement(label,signal);
        break;
      case 'gesture':
        if(!this.gesture)throw Error('Bewegungsgesten nicht verfügbar.');
        return this.gesture(schemas.gesture.parse(body),signal);
      case 'stop-robot': this.stop('Stop tool requested'); return {status:'completed'};
      case 'get-job': return this.jobs.get(String(args.id))??{status:'unavailable'};
      case 'list-movements': return this.listHardwareMovements?.()??this.store.movements();
      case 'list-places': {
        const floors=this.store.floors().filter(floor=>!args.floor||floor.name.toLowerCase()===String(args.floor).toLowerCase());
        return floors.map(floor=>({
          floor:floor.name,active:floor.name===this.floor,revision:floor.active,
          places:floor.active?this.store.revision(floor.active).annotations.filter(entry=>entry.kind!=='keep-out'&&entry.kind!=='carpet'):[]
        }));
      }
      case 'get-robot-status': return this.state();
      case 'get-map': {
        const map=this.activeMap((args.floor as string|undefined)??this.floor);
        const {cells,...geometry}=map.grid;
        const at=args.at as Pick<Pose,'x'|'y'>|undefined;
        const occupancy=at&&mapCell(map.grid,at);
        return {revision:map.id,floor:map.floor,frame:'map',units:'metres; heading in radians counterclockwise from +x',
          geometry,annotations:map.annotations,pose:this.revision===map.id?this.pose:null,
          query:at&&{at,occupancy:occupancy===null?'outside':occupancy===0?'free':occupancy===-1?'unknown':'occupied',
            zones:map.annotations.filter(a=>(a.kind==='room'||a.kind==='keep-out'||a.kind==='carpet')&&inside(at,a.vertices)).map(a=>a.name)}};
      }
      case 'create-poi':
      case 'delete-poi': {
        const map=this.activeMap((args.floor as string|undefined)??this.floor);
        const matches=map.annotations.filter(a=>a.name.toLowerCase()===label.toLowerCase());
        if(tool==='create-poi') {
          if(matches.length) throw new Error('A place with this name already exists');
          const center=args.center as Pick<Pose,'x'|'y'>|undefined??(this.revision===map.id?this.pose:null);
          if(!center||mapCell(map.grid,center)!==0||map.annotations.some(a=>a.kind==='keep-out'&&inside(center,a.vertices))) {
            throw new Error('A known free position on the active map is required');
          }
          const poi={kind:'poi' as const,name:label,center:{x:center.x,y:center.y},radius:Number(args.radius)};
          return {status:'created',revision:this.updatePlaces(map,[...map.annotations,poi]),poi};
        }
        const pois=matches.filter(a=>a.kind==='poi');
        if(pois.length!==1) throw new Error('Expected exactly one matching point of interest');
        const existing=[...this.poiDeletions].find(([,pending])=>pending.revision===map.id&&pending.name===pois[0].name);
        const id=existing?.[0]??randomUUID();
        if(this.poiDeletions.size>=20&&!existing) throw new Error('Resolve pending deletion requests first');
        this.poiDeletions.set(id,{revision:map.id,floor:map.floor,name:pois[0].name});
        this.emit('change');
        return {status:'confirmation required',id,detail:'The user must confirm deletion in the Overview dashboard'};
      }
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
        if(args.revision){
          if(!current||!this.pose||this.store.floors().find(row=>row.name===current.floor)?.active!==current.id)
            throw new Error('Position auf der aktiven Karte unbekannt.');
          if(this.work||this.lease||this.mode==='setup')throw new Error('Bitte zuerst die Fahrt oder Aufnahme beenden.');
          if(current.annotations.some(a=>a.name.toLowerCase()===label.toLowerCase()))throw new Error('Dieser Name ist bereits vergeben.');
          if(current.annotations.length>=500)throw new Error('Die Karte enthält bereits 500 Einträge.');
          const dock=args.dock as Pose|undefined;
          if(dock&&Math.hypot(dock.x-this.pose.x,dock.y-this.pose.y)>.07)
            throw Error('Der Roboter hat sich seit dem Öffnen des Dialogs bewegt. Bitte speichere die Position erneut.');
          const place:Annotation=dock?{kind:'dock',name:label,approach:dock,finalApproach:true}:{kind:'pose',name:label,pose:this.pose};
          return {revision:this.updatePlaces(current,[...current.annotations,place])};
        }
        if(!this.pose||!current) return {status:'localization required'};
        return this.store.annotate(current.id,[...current.annotations.filter(a=>a.name!==label),{kind:'pose',name:label,pose:this.pose}]);
      case 'remember-movement':
        if(this.rememberHardwareMovement)return this.rememberHardwareMovement(label,args.replace===true);
        if(!this.moves.length) return {status:'blocked',detail:'No manual movement recorded'};
        this.store.saveMovement(label,this.moves.slice());
        return {status:'completed',segments:this.moves.length};
      case 'relocalize':
        if(!this.simulated&&this.mode!=='setup'&&args.floor&&args.floor!==this.localizationFloor) {
          if(this.navigating) throw new Error('Stop navigation before changing floors');
          this.select(this.activeMap(String(args.floor)).floor);
        }
        return this.startJob(tool,async signal=>{
          if(this.mode==='setup') return {status:'blocked',detail:'Finish mapping first'};
          if(!this.simulated) {
            return this.matchLocation()
              ?{detail:'Position estimated from LiDAR'}:{status:'localization required',detail:'Hold still within a mapped area while LiDAR searches for a unique match'};
          }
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
    if(tool==='dock'||tool==='navigate-to'&&current?.annotations.some(a=>a.kind==='dock'&&a.finalApproach&&a.name.toLowerCase()===label.toLowerCase())){
      if(!current)return {status:'localization required'};
       if((args.revision||args.waitForRoute)&&args.revision!==current.id)throw Error('Die angezeigte Karte ist nicht mehr aktiv.');
      return this.startDock(current,label,undefined,tool==='dock'?args.recoveryPose as Pose|undefined:undefined,
         tool==='dock'&&args.recoveryBackoff===true,tool==='navigate-to'&&args.waitForRoute===true);
    }
    const navigation=tool==='navigate-to'||tool==='navigate-point'||tool==='drive-distance';
    const hardware=navigation&&!this.simulated&&this.mode==='remote'?this.hardwareNavigation:null;
    const simulatedDrive=this.simulated&&(this.mode==='autonomous'||(this.mode==='remote'&&tool==='drive-distance'));
    if(tool==='drive-distance'&&this.navigating)throw new Error('Es läuft bereits eine Fahrt. Bitte zuerst beenden.');
    if(!hardware&&!simulatedDrive) throw new Error(tool==='drive-distance'?'Streckenfahrt nicht verfügbar. Fahrfreigabe und Kartenaufnahme prüfen.':'Autonomous driving unavailable');
    if(tool==='navigate-point'&&args.revision!==current?.id) throw new Error('The displayed map is not the localized map');
    const leaveDock=hardware&&this.dockDeparture;
    if(!this.work&&!this.lease)this.dockActivity();
    return this.startJob(tool,async signal=>{
      if(!current||(!this.pose&&!leaveDock)) return {status:'localization required'};
      if(navigation&&this.store.floors().find(row=>row.name===current.floor)?.active!==current.id) {
        return {status:'localization required',detail:'The active map changed'};
      }
      let departure=0;
      if(leaveDock){
        if(tool==='drive-distance'&&args.distance===0)return {displacement:0};
        if(tool==='drive-distance'&&Number(args.distance)<0&&Number(args.distance)>-.4)
          throw Error('Ausdocken erfordert 40 cm Rückfahrt und eine halbe Drehung. Angeforderte Strecke zu kurz.');
        if(args.waitForRoute===true&&args.revision!==current.id)throw Error('Die angezeigte Karte ist nicht mehr aktiv.');
        if(tool==='navigate-to'){
          const targets=current.annotations.filter(a=>a.name.toLowerCase()===label.toLowerCase()&&a.kind!=='keep-out'&&a.kind!=='carpet');
          if(targets.length!==1)return {status:'blocked',detail:'Ziel auf der aktiven Karte nicht eindeutig gefunden.'};
        }
        const exit=await this.departAndLocate(current,signal);
        if(!exit)
          return {status:'localization required',detail:'Position nach dem Ausdocken nicht auf der aktiven Karte bestätigt.'};
        departure=exit.distance;
        if(tool==='drive-distance'&&Number(args.distance)<0)
          return {displacement:-departure,detail:`Ausgedockt: ${(departure*100).toFixed(1)} cm rückwärts und gewendet. Keine weitere Rückfahrt Richtung Station.`};
      }
       if(args.waitForRoute===true&&(tool==='navigate-to'||tool==='navigate-point')){
         if(args.revision!==current.id)throw Error('Die angezeigte Karte ist nicht mehr aktiv.');
          if(!hardware)await this.waitForNavigationRoute(tool==='navigate-to'?{revision:current.id,name:label}:
            {revision:current.id,x:Number(args.x),y:Number(args.y)},signal);
       }
       const origin=this.pose!;
      if(tool==='drive-distance') {
        const distance=Number(args.distance);
        if(!distance)return {displacement:0};
        const target={...origin,x:origin.x+distance*Math.cos(origin.heading),y:origin.y+distance*Math.sin(origin.heading)};
        const map=hardware?this.navigationMap(current):current;
        if(!this.safeSegment(map,origin,target))throw new Error('Die gerade Strecke ist auf der Karte nicht frei.');
        if(this.job){
          this.job.route={revision:current.id,points:[origin,target]};
          this.emit('change');
        }
        const displacement=hardware?await hardware(map,[target],signal,false):await this.follow(map,[target],signal);
        return {displacement:Math.sign(distance)*displacement,...(leaveDock?{detail:'Nach dem Ausdocken in neuer Ausrichtung gefahren.'}:{})};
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
      const matches=tool==='navigate-point'?[{kind:'pose' as const,pose:{x:Number(args.x),y:Number(args.y),heading:origin.heading}}]:
        current.annotations.filter(a=>a.name.toLowerCase()===label.toLowerCase()&&a.kind!=='keep-out'&&a.kind!=='carpet');
      if(matches.length!==1) {
        const otherFloor=this.store.floors().some(f=>f.name!==current.floor&&f.active&&this.store.revision(f.active).annotations.some(a=>a.name.toLowerCase()===label.toLowerCase()));
        return {status:'blocked',detail:matches.length?'Ambiguous target':otherFloor?'Target is on another floor':'Unknown target'};
      }
      const target=matches[0];
      if(target.kind==='keep-out'||target.kind==='carpet') throw new Error('Keep-out zone');
      const exact=target.kind==='room'?target.arrival:target.kind==='pose'?target.pose:target.kind==='dock'?target.approach:null;
       let navigationMap=navigation?this.navigationMap(current):current;
        const exit=hardware&&!leaveDock?this.dockExit(navigationMap,origin):null;
       if(exit)navigationMap=dockLaneMap(navigationMap,origin,this.liveScan);
       let start=exit?.at(-1)??origin;
       let path:Pose[];
       const plan=()=>this.navigationPath(navigationMap,start,exact,target.kind==='poi'?target:null,tool==='navigate-to'&&target.kind==='pose');
       try{path=plan();}
       catch(error){
         if(exit||!hardware||!exact||!(error instanceof Error)||error.message!=='Kein erreichbarer Weg zum Ziel')throw error;
          if(!segmentFree(current,exact,exact))throw error;
          return {displacement:departure+await hardware(navigationMap,[],signal,tool!=='navigate-point',{goal:exact,error})};
       }
       if(hardware&&exit){
         if(this.job){
           this.job.detail='Ladestation verlassen';
           this.job.route={revision:current.id,points:[origin,...exit,...path]};
           this.emit('change');
         }
         departure=await hardware(navigationMap,exit,signal,false,undefined,false,undefined,true);
         signal.throwIfAborted();
         if(!this.pose||this.revision!==current.id)throw Error('Position nach der Ausfahrt nicht verfügbar.');
         start=this.pose;
         navigationMap=this.navigationMap(current);
         path=plan();
         if(this.job)delete this.job.detail;
       }
       if(navigation&&this.job) {
         this.job.route={revision:current.id,points:[start,...path]};
        this.emit('change');
      }
      if(hardware) {
        const reached=path.at(-1);
        const offset=exact&&reached?Math.round(100*Math.hypot(reached.x-exact.x,reached.y-exact.y)):0;
        const detail=offset?`Sicherer Zielpunkt ${offset} cm neben der gespeicherten Position.`:undefined;
         return {detail,displacement:departure+await hardware(navigationMap,path,signal,tool!=='navigate-point'&&target.kind!=='poi')};
      }
      const displacement=await this.follow(current,path,signal);
      return {displacement};
    });
  }
}
