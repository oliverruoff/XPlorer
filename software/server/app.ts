import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import {createReadStream,existsSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {resolve} from 'node:path';
import {PassThrough,type Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {Skills} from './skills.ts';
import {Cron} from './cron.ts';
import {createRobotTools,makeChat,type ChatPrompt} from '../agent/chat.ts';
import {checkWakeWord,defaultTranscriptionModel,defaultWakeWords,startVoice,probeTranscription,transcribeCommand,transcriptionKey,transcriptionLanguages,transcriptionModels,transcriptionModes,voiceLanguages,voiceLanguageSchema,voiceModel,type TrainedWake,type WakeExample,type TranscriptionMode,type VoiceLanguage} from './voice.ts';
import {hasLidarRanges,legacyDriveLimit,lidarRangeTimeoutMs,limitWheelDuty,mappingRequest,navigationFault,odometryFault,NavigationRefresh,pollHardware,writeManualDrive,type ImuSample,type ScanSample,type WheelSample} from './hardware.ts';
import {LocalizationEstimator,StationaryRecovery} from './localization.ts';
import {dashboardViews,easyAlias} from '../dashboard-views.ts';
import {defaultDriveSpeed,driveSpeedOptions,driveSpeeds,joystickWheelDuty,manualWheelDuty} from '../drive-speed.ts';
import {Media} from './media.ts';
import {Pet,actionHint,petSettings,quiet,reflex,type Reply} from './pet.ts';
import {availableVoices,voices} from './pet-voice.ts';
import {registerLiveAudio} from './live-audio.ts';
import {mediaSchemas,soundCues,type MediaTool} from './media-schema.ts';
import {robotSound,type PetCall} from './sounds.ts';
import {Vision,visionInstalled,confirmedPerson,FollowMotion,type Frame} from './vision.ts';
import {look,presenceInstalled,Visits} from './presence.ts';
import {Camera} from './camera.ts';
import {type ExitGuard,activeHints,checkTripMap,chooseRoom,exitFault,searchMap,searchVisit,waitTripJob} from './people-search.ts';
import {Standby,defaults,idleSettings,cpuLimit} from './standby.ts';
import {authorizeHub,hubConnected,switchRelay,waitForHub} from './usb-hub.ts';
import {avoidPatches,classifyFloor,floorCapacity,confirmedPatch,floorTrip,patches,forget,learnedCarpets} from './floor-learning.ts';
import {Robot} from './robot.ts';
import {Recovery} from './recovery.ts';
import {driveRoute} from './navigation.ts';
import {GestureMotion,type Gesture} from './gesture.ts';
import {atDockRecordingStart,DockStartMissed,DockTraceReplay,dockOdometryPose,maxDockRecordingMs,maxMovementMs,MovementCapture,MovementReplay} from './movement.ts';
import {checkDockReverseTrack,dockEntrySweep,dockReverseDuty,protectedPoint} from './dock-exit.ts';
import {segmentFree} from './planning.ts';
import {PickupReaction} from './pickup.ts';
import {annotation,chargingSettings,chatSettings,defaultChat,companionSettings,defaultCompanion,dockingSettings,name,schemas,type DockRecording,type MapTexture,type Revision,type ToolName} from './schema.ts';
import {Store,defaultMovementNames} from './store.ts';
import {LineHold} from './line-hold.ts';
import {batteryVoltageRange,forecastVoltage} from './battery.ts';
import {VoiceLog,type VoiceTool} from './voice-log.ts';
import {mapAlignment} from './map-extension.ts';
import {scanMatcher} from './scan-map.ts';
import {activeDataDirectory,backupContentType,exportRobotBackup,stageRobotBackup} from './backup.ts';

type Options={directory:string;token?:string;simulated:boolean;provider:string;camera?:boolean;secureCookie?:boolean;rosSocket?:string;voice?:boolean;openDashboard?:boolean;piTerminal?:boolean;imuRest?:string;restartAfterRestore?:()=>void};
const pair=z.object({floor:name,id:z.uuid()});
const maxMapTextures=1200;
const drive=z.object({
  linear:z.number().min(-.15).max(.15),angular:z.number().min(-.7).max(.7),
  setupFloor:name.optional(),speed:z.enum(driveSpeedOptions).optional(),dockCreep:z.boolean().optional(),joystick:z.boolean().optional()
});
const closeEnough=(a:string,b:string)=>{
  const left=Buffer.from(a),right=Buffer.from(b);
  return left.length===right.length&&timingSafeEqual(left,right);
};

export async function createApp(options:Options) {
  const password=options.token??'alf-e';
  const app=Fastify({bodyLimit:256_000});
  const imuRest=z.tuple([z.number(),z.number(),z.number()]).safeParse(options.imuRest?.split(',').map(Number)).data;
  const robot=new Robot(new Store(activeDataDirectory(options.directory)),options.simulated);
  const localization=new LocalizationEstimator();
  let publishedPose=robot.pose;
  let publishedJumps=0;
  let localizationMap:ReturnType<typeof robot.store.revision>|null=null;
  const suppressLidarFixes=process.env.XPLORER_TEST_NO_LIDAR_FIX==='1';
  let lastRangeScan:ScanSample|null=null;
  let backupBusy=false,restorePending=false;
  const companionSettingsAtStart=companionSettings.parse(robot.store.setting('companion',defaultCompanion));
  let motionDistance=companionSettingsAtStart.motionDistanceCm/100;
  let noProgressSeconds=companionSettingsAtStart.noProgressSeconds;
  if(options.simulated&&!robot.store.floors().length) robot.store.createFloor('Ground Floor');
  let imu:ImuSample|null=null;
  let wheels:WheelSample|null=null;
  let driveReady=false;
  let slamReady=false;
  let mappingSession:string|null=null;
  const setupTextures=new Map<string,MapTexture&{jpeg:Buffer}>();
  let textureAnchor:{revision:string;segment:string;alignment:ReturnType<typeof mapAlignment>}|null=null;
  let textureMatcher:{revision:string;match:ReturnType<typeof scanMatcher>}|null=null;
  function textureEstimate(revision:string|null){
    const anchor=textureAnchor,odom=wheels?.pose;
    if(!anchor||!revision||anchor.revision!==revision||!odom||odom.segment!==anchor.segment||odometryFault(wheels))return null;
    return {...anchor.alignment.toMap(odom.x,odom.y),heading:odom.yaw+anchor.alignment.angle};
  }
  let mappingBusy=false;
  const mappingChecks=()=>({
    slam:slamReady,
    lidar:Boolean(robot.liveScan),
    encoders:Boolean(wheels?.pose?.calibrated&&Date.now()-wheels.observedAt<1500),
    motor:driveReady,
  });
  const mappingReady=()=>Object.values(mappingChecks()).every(Boolean);
  const rosRestartRequest='/run/xplorer-power/ros-restart';
  const rosRestarting=()=>Boolean(!options.simulated&&options.rosSocket&&existsSync(rosRestartRequest));
  const controlledLidar=!options.simulated&&process.env.XPLORER_LIDAR_RELAY==='1';
  const controlledHub=!!(!controlledLidar&&!options.simulated&&options.rosSocket&&process.env.XPLORER_USB_HUB==='1');
  let lidarEnabled=robot.store.setting<boolean>('lidarEnabled',true);
  let lidarPowered:boolean|undefined,lidarError:string|undefined,lidarStartedAt=0,nextLidarRetry=0;
  let powerLoadSettlesAt=0;
  let dockPowerMotion=false,checkDockPower=false;
  const settlePowerLoad=()=>{powerLoadSettlesAt=Date.now()+5000;};
  const switchLidarRelay=(on:boolean)=>{
    settlePowerLoad();
    switchRelay(on);
  };
  let lidarLastUse=performance.now(),lidarRequests=0,lidarParked=false;
  const lidarReady=()=>!controlledLidar||(lidarEnabled&&lidarPowered===true&&
    !!robot.liveScan&&robot.liveScan.observedAt>lidarStartedAt&&Date.now()-robot.liveScan.observedAt<1500);
  let hubTarget:boolean|undefined;
  let hubReady=!controlledHub,hubError:string|undefined;
  let hubTask:Promise<void>|undefined;
  let hubAbort=new AbortController();
  let nextHubRetry=0;
  let manualLease:{id:string;left:number;right:number;until:number;dock?:boolean}|null=null;
  const recovery=new Recovery();
  let navigationDuty:[number,number]=[0,0];
  const lineHold=new LineHold();
  let activeDrive:{stopRequired:boolean;stoppedAt:number;refresh:NavigationRefresh;error?:unknown;corner:boolean;dockExit:boolean}|null=null;
  let wheelOnlyUndock=false;
  let trip:{controller:AbortController;automatic:boolean}|undefined;
  let startingTripJob=false;
  let tripStatus='';
  let guardedExit:number|undefined;
  let laneGuard:ExitGuard|undefined;
  const departureFault=(remaining:number)=>exitFault(movementScan(),remaining,Date.now(),laneGuard);
  let teachingDock=false;
  type DockPoseAnchor={revision:string;start:DockRecording['start'];origin:NonNullable<WheelSample['pose']>};
  let parkedDockPose:DockPoseAnchor|null=null;
  let replayDockPose:DockPoseAnchor|null=null;
  let dockPoseWasLocked=false;
  let dockRecording:(DockPoseAnchor&{
    owner:string;
    capture:MovementCapture;trace:DockRecording['trace'];expires:number;first?:number;lastSample:number;error?:string;
  })|null=null;
  let gestureRun:{motion:GestureMotion|MovementReplay|DockTraceReplay|FollowMotion;capture:MovementCapture;
    finish:(error?:unknown,result?:unknown)=>void;deadline:number;signal?:AbortSignal;scanRequired:boolean;dock?:boolean}|null=null;
  let teaching:{capture:MovementCapture;until:number;first?:number;controller?:string}|null=null;
  let lastMovement:ReturnType<MovementCapture['finish']>=null;
  let movementVersion=0;
  let preparingMovement=0;
  let drivePending=false,wasDriving=false;
  let legacyDrive=false;
  let imuObservedAt=0;
  let gyroBias:number|null=null;
  let gravity=imuRest?Math.hypot(...imuRest):null;
  const pickup=new PickupReaction(imuRest);
  const startHardware=()=>options.rosSocket&&!options.simulated?pollHardware(options.rosSocket,(power,sample,scan,encoders,ready,slam)=>{
    imu=sample;
    wheels=encoders;
    driveReady=ready===true;
    slamReady=slam===true;
    let moving=false;
    if(sample&&Date.now()-sample.observedAt<1500) {
      const magnitude=Math.hypot(sample.ax,sample.ay,sample.az);
      gravity??=magnitude;
      const elapsed=(sample.observedAt-imuObservedAt)/1000;
      const accelerating=Math.abs(magnitude-gravity)>.9;
      if(sample.observedAt>imuObservedAt) {
        if(elapsed>1.5) gyroBias=null;
        if(!accelerating&&Math.abs(sample.yawRate)<.08) {
          gyroBias=gyroBias===null?sample.yawRate:gyroBias+.08*(sample.yawRate-gyroBias);
        }
        imuObservedAt=sample.observedAt;
      }
      moving=accelerating||Math.abs(sample.yawRate-(gyroBias??0))>.12;
    }
     const now=Date.now();
     const rawScan=controlledLidar&&(!lidarPowered||!scan||scan.observedAt<=lidarStartedAt)?null:scan;
     if(controlledLidar&&!lidarPowered||rawScan&&lastRangeScan&&rawScan.observedAt<lastRangeScan.observedAt)
       lastRangeScan=null;
     if(hasLidarRanges(rawScan)&&rawScan.observedAt<=now&&(!lastRangeScan||rawScan.observedAt>lastRangeScan.observedAt))
       lastRangeScan=rawScan;
      const activeDockPose=dockRecording&&!dockRecording.error?dockRecording:replayDockPose;
      if(parkedDockPose&&(robot.mode!=='remote'||parkedDockPose.revision!==robot.revision||
        encoders?.pose&&encoders.pose.segment!==parkedDockPose.origin.segment))parkedDockPose=null;
      if(parkedDockPose&&encoders?.pose&&!odometryFault(encoders,now)&&
        Math.hypot(encoders.pose.x-parkedDockPose.origin.x,encoders.pose.y-parkedDockPose.origin.y)>.55)
        parkedDockPose=null;
      const dockPose=activeDockPose?.revision===robot.revision?activeDockPose:parkedDockPose;
      if(dockPose&&!dockPoseWasLocked)localization.discardCorrection();
      if(!dockPose&&(dockPoseWasLocked||robot.pose!==publishedPose||robot.revision!==localization.revision))
        localization.anchor(robot.pose,robot.revision,encoders,now);
      dockPoseWasLocked=!!dockPose;
      if(dockPose){
        if(encoders&&encoders.pose?.segment===dockPose.origin.segment&&!odometryFault(encoders,now))
          robot.pose=dockOdometryPose(dockPose.start,dockPose.origin,encoders);
      }else {
        const previous=robot.pose;
        robot.pose=localization.predict(encoders,sample,now);
        if(previous&&!robot.pose&&activeDrive&&!activeDrive.corner&&!activeDrive.dockExit&&
           (robot.job?.action==='navigate-point'||robot.job?.action==='navigate-to')){
          navigationDuty=[0,0];
          // A restarted encoder segment must pass a new standstill check before global matching.
          activeDrive.refresh=new NavigationRefresh();
        }
      }
     if(localization.jumps!==publishedJumps){
       publishedJumps=localization.jumps;
       navigationDuty=[0,0];
       robot.resetLocationEvidence();
     }
     const inMotion=moving||wasDriving||!!encoders?.motorDuty?.some(duty=>duty!==0);
      if(!dockPose&&robot.pose&&robot.revision&&hasLidarRanges(rawScan)&&!activeDrive?.corner&&!activeDrive?.dockExit&&robot.mode!=='setup'&&!suppressLidarFixes){
       if(localizationMap?.id!==robot.revision)localizationMap=robot.store.revision(robot.revision);
       localization.correct(localizationMap,rawScan,now);
     }
      if(!dockPose)robot.pose=localization.pose;
      publishedPose=robot.pose;
      robot.updateScan(rawScan,inMotion,true,!dockPose&&localization.mode(now)==='fused',!!dockPose);
    if(robot.pose&&robot.revision&&encoders?.pose&&!odometryFault(encoders)){
      const {x,y,yaw,segment}=encoders.pose;
      textureAnchor={revision:robot.revision,segment,alignment:mapAlignment(robot.pose,{x,y,heading:yaw})};
    }
      robot.updatePower(power,inMotion,!!power&&power.observedAt<powerLoadSettlesAt,
        !controlledLidar||lidarPowered===false);
      if(inMotion)checkDockPower=false;
      else if(dockPowerMotion)checkDockPower=robot.shouldCheckDockAfterMotion;
      dockPowerMotion=inMotion;
     const parked=!closing&&hubReady&&!robot.navigating&&!manualLease&&!gestureRun&&!teaching&&
       !wasDriving&&!drivePending&&encoders!==null&&Date.now()-encoders.observedAt<600&&
       encoders.motorDuty?.every(duty=>duty===0)===true;
      const mood=pickup.update(sample,parked);
       if(mood){
         parkedDockPose=null;
         replayDockPose=null;
         if(dockRecording)dockRecording.error='Aufnahme abgebrochen: Roboter wurde angehoben.';
        localization.anchor(null,robot.revision,encoders,now);
        robot.pose=null;
        textureAnchor=null;
      }
     if(mood&&!media.busy&&voicePhase==='idle'&&!pendingVoice&&!pendingText) {
       void media.sound(mood).catch(error=>console.warn('Pickup sound:',error));
     }
  },()=>robot.navigating||teachingDock||!!dockRecording||!!manualLease||!!gestureRun||preparingMovement>0,()=>energy.mode):()=>{};
  const navigationScan=()=>{
    const now=Date.now();
    if(controlledLidar&&(!lidarPowered||!lastRangeScan||lastRangeScan.observedAt<=lidarStartedAt))return null;
    if(robot.liveScan?.yaw===null)return null;
    return lastRangeScan&&lastRangeScan.observedAt<=now&&now-lastRangeScan.observedAt<lidarRangeTimeoutMs?lastRangeScan:null;
  };
  const sockets=new Map<string,(message:string)=>void>();
  const sessionsPath=resolve(options.directory,'.dashboard-sessions.json');
  const storedSessions=!options.openDashboard&&existsSync(sessionsPath)
    ? z.array(z.uuid()).parse(JSON.parse(readFileSync(sessionsPath,'utf8'))) : [];
  const sessions=new Set(storedSessions);

  const floorRange=Number(process.env.XPLORER_FLOOR_RANGE_M);
  const learnFloor=options.camera&&process.env.XPLORER_FLOOR_LEARNING==='1'&&floorRange>=.2&&floorRange<=.6;
  let floorBusy=false,floorGeneration=0,nextPhoto=0;
  if(options.rosSocket&&!options.simulated) robot.hardwareNavigation=async(map,path,signal,alignAtGoal,failure,dockStraight,corner,dockExit,contactSeen,dockFootprint,dockLocalTurn,preciseArrival)=>{
    if(!lidarReady())throw Error('LiDAR ist ausgeschaltet oder liefert noch keine Scans.');
    if(controlledHub&&!hubReady)throw Error('USB-Hub und LiDAR sind noch nicht bereit.');
    if(teaching||gestureRun||wasDriving||(manualLease&&manualLease.until>performance.now())) throw new Error('Another controller is driving');
    const start=robot.pose;
    if(!start||robot.revision!==map.id)throw Error('Keine fortlaufende Position auf dieser Karte.');
    const observe=floorTrip(robot.store,map,floorRange),generation=floorGeneration;
    const areas=learnFloor?patches(robot.store,map.id):[];
    let commandedMotion=false;
    const docking=robot.job?.action==='dock';
    const recoverable=robot.job?.action==='navigate-point'||robot.job?.action==='navigate-to';
    let search:StationaryRecovery|undefined;
    const savedMap=robot.store.revision(map.id);
    const locating='Position verloren – suche Standort per LiDAR …';
    const run:NonNullable<typeof activeDrive>={stopRequired:false,stoppedAt:0,refresh:new NavigationRefresh(),corner:!!(corner||dockFootprint),dockExit:!!dockExit};
    if(run.corner||dockExit)localization.discardCorrection();
    activeDrive=run;
    try {
      const displacement=await driveRoute(map,start,path,signal,{
        straightOnly:robot.job?.action==='drive-distance'||dockStraight,
         dockStraight,corner,dockExit,contactSeen,dockFootprint,dockLocalTurn,suppressDockFixes:suppressLidarFixes,
         noProgressSeconds,preciseArrival,
         lidarEscape:robot.job?.action==='navigate-point'||robot.job?.action==='navigate-to',
        failure,
        avoid:areas.length?(m,p,path)=>avoidPatches(m,p,path,areas):undefined,
        floorPhoto:learnFloor?async (at,stop)=>{
          const now=performance.now();
          if(floorBusy||closing||generation!==floorGeneration||now<nextPhoto||!floorCapacity())return null;
          const x=at.x+floorRange*Math.cos(at.heading),y=at.y+floorRange*Math.sin(at.heading);
          if(areas.some(p=>confirmedPatch(p)&&Date.now()-p.time<86400000&&Math.hypot(p.x-x,p.y-y)<.15))return null;
          nextPhoto=now+2000;
          floorBusy=true;
          const deadline=AbortSignal.any([signal,stop,AbortSignal.timeout(600)]);
          let jpeg:Buffer;
          try{
            do{jpeg=await camera.snapshot(deadline);}while(performance.now()-now<150);
            if(closing||robot.job?.status!=='running'||deadline.aborted)throw new Error('Inactive');
          }catch{floorBusy=false;return null;}
          const photo=classifyFloor(jpeg,AbortSignal.any([signal,AbortSignal.timeout(2000)]))
            .catch(()=>'unknown' as const).finally(()=>{floorBusy=false;});
          return {observe:async(start,encoder,fix)=>{
            const surface=await photo;
            if(!closing&&!signal.aborted&&generation===floorGeneration)await observe(start,encoder,fix,Promise.resolve(surface));
          }};
        }:undefined,
        help:process.env.XPLORER_AGENT_RECOVERY==='1'?async(event,abort)=>{
          navigationDuty=[0,0];
          abort.throwIfAborted();
          if(event.error.startsWith('Navigation gestoppt:')||run.error) return 'stop';
          const job=robot.job;
          if(job){job.detail='Pi-Hilfe: '+event.error;robot.emit('change');}
          const terminal=recovery.connected;
          const transcript=recovery.startTranscript(event,terminal?'terminal':'helper');
          let choice;
          try{
            if(terminal)choice=await recovery.ask(event,abort,transcript.id);
            else{
              if(!robot.navigationHelp)throw new Error('Kein Pi-Modell konfiguriert');
              choice=await robot.navigationHelp(event,abort,entry=>recovery.record(transcript.id,entry));
            }
            transcript.decision=choice;
          }catch(error){
            transcript.error=error instanceof Error?error.message:String(error);
            abort.throwIfAborted();
            console.info('Navigation: Pi-Hilfe nicht erreichbar',error instanceof Error?error.message:'Unbekannter Fehler');
            throw new Error(event.error+' · Pi-Hilfe nicht erreichbar.');
          }finally{
            if(job)delete job.detail;
          }
          console.info('Navigation: Ergebnis der Pi-Hilfe',choice,event.error);
          abort.throwIfAborted();
          if(choice==='stop')throw new Error(event.error+' · Pi-Hilfe: keine Freigabe zur Weiterfahrt.');
          if(job&&job.status==='running')robot.emit('change');
          return choice;
        }:undefined,
        read:async()=>{
          const recoverySeconds=45;
          const since=Date.now(),deadline=performance.now()+(recoverable?recoverySeconds*1000:3000);
          for(;;){
            signal.throwIfAborted();
            if(robot.job?.status==='paused'){await robot.waitForNavigation(signal);continue;}
            if(closing||mappingBusy||rosRestarting()) throw new Error('Navigation interrupted by maintenance');
            if(run.error)throw run.error;
            const scan=navigationScan();
            if(legacyDrive){
              navigationDuty=[0,0];
              throw Error('Navigation gestoppt: ROS-Brücke, Encoder oder Sensordaten nicht bereit');
            }
            run.refresh.check(wheels,scan,Date.now(),driveReady&&!run.stopRequired);
            if((run.corner||dockExit)&&commandedMotion&&(run.refresh.pending||!wheels?.velocityMode))
              throw Error('Ladefahrt gestoppt: Sensor- oder Antriebsausfall.');
            const pose=robot.revision===map.id?robot.pose:null;
            if(!pose){
              navigationDuty=[0,0];
              if(!recoverable||robot.revision!==map.id||run.corner||dockExit)
                throw Error('Navigation gestoppt: Positionskontinuität verloren.');
              if(!search){
                search=new StationaryRecovery();
                console.info('Navigation: Standortsuche im Stand');
                if(robot.job){robot.job.detail=locating;robot.emit('change');}
              }
              if(performance.now()>=deadline)throw Error(`Navigation gestoppt: Position innerhalb von ${recoverySeconds} s nicht sicher bestätigt.`);
              if(driveReady&&wheels?.curveReady&&scan&&!run.stopRequired&&!wasDriving&&!drivePending&&
                 run.refresh.ready(wheels,scan,Math.max(since,run.stoppedAt))){
                const fix=search.check(savedMap,wheels,scan,Date.now());
                if(fix){
                  localization.anchor(fix,map.id,wheels,Date.now());
                  robot.pose=publishedPose=fix;
                  publishedJumps=++localization.jumps;
                  robot.resetLocationEvidence();
                  search.reset();
                  search=undefined;
                  if(robot.job?.detail===locating)delete robot.job.detail;
                  console.info('Navigation: Position bestätigt, plane Route neu');
                  robot.emit('change');
                  return {scan,wheels,pose:fix,jumps:publishedJumps,fused:true};
                }
              }else search.reset();
              await delay(15,undefined,{signal});
              continue;
            }
            if(!run.refresh.pending&&driveReady&&!run.stopRequired&&scan&&wheels?.curveReady)
              return {scan,wheels,pose,jumps:publishedJumps,fused:localization.mode(Date.now())==='fused'};
            navigationDuty=[0,0];
            if(performance.now()>=deadline){
              const now=Date.now();
              throw Error(`Navigation gestoppt: keine stabilen Rad- und LiDAR-Daten im Stand `+
                `(Räder ${wheels?`${now-wheels.observedAt} ms`:'fehlen'}, LiDAR ${scan?`${now-scan.observedAt} ms`:'fehlt'}, `+
                `Antrieb ${driveReady?'bereit':'nicht bereit'}, Stopp ${run.stopRequired?'ausstehend':'frei'}, `+
                `Motor ${wasDriving||drivePending?'aktiv':'still'}).`);
            }
            if(driveReady&&wheels?.curveReady&&scan&&!run.stopRequired&&!wasDriving&&!drivePending&&
              run.refresh.ready(wheels,scan,Math.max(since,run.stoppedAt)))return {scan,wheels,pose,jumps:publishedJumps};
            await delay(15,undefined,{signal});
          }
        },
        drive:(left,right)=>{
          if(signal.aborted||robot.job?.status==='paused') return;
          commandedMotion ||= Boolean(left||right);
          navigationDuty=[left,right];
        },
        pose:()=>{},
        observe:(hits,free,now)=>robot.observeRoute(hits,free,now),
        motionNear:pose=>robot.motionNear(pose,motionDistance),
        movingBuffer:()=>({ids:robot.movingCells(),distance:motionDistance}),
        route:points=>{
          if(docking&&robot.job?.route)points=[...points,robot.job.route.points.at(-1)!];
          if(robot.job) robot.job.route={revision:map.id,points};
          robot.emit('change');
        },
        waitForResume:()=>robot.waitForNavigation(signal)
      },alignAtGoal,savedMap.grid);
       if((docking||dockExit)&&commandedMotion){
        const stoppedAfter=Date.now();
        await waitForHub(()=>!drivePending&&!wasDriving&&!run.stopRequired&&!!wheels&&wheels.observedAt>stoppedAfter&&
          !wheels.motorDuty?.some(duty=>duty!==0),3000,signal);
        if(run.error)throw run.error;
      }
      return displacement;
    } finally {
      navigationDuty=[0,0];
      search?.reset();
      if(robot.job?.detail===locating)delete robot.job.detail;
      activeDrive=null;
    }
  };
  const camera=new Camera();
  const broadcast=(type:string,data:unknown)=>{
    const payload=JSON.stringify({type,data});
    for(const send of sockets.values()) send(payload);
  };
  const media=new Media(camera,options.camera===true,options.simulated,broadcast);
  const savedVolume=()=>robot.store.setting<number>('speakerVolume',30);
  if(process.env.XPLORER_MIXER_CARD) {
    try { await media.setVolume(savedVolume()); }
    catch(error) { app.log.warn({err:error},'Speaker volume could not be restored'); }
  }
  let chat:ChatPrompt=async()=>{ throw new Error('Chat provider unavailable'); };
  const pet=new Pet();
  const routerPath=resolve(robot.store.directory,'openrouter-voice.key');
  if(existsSync(routerPath))pet.routerKey=readFileSync(routerPath,'utf8').trim();
  let preferences=petSettings.parse(robot.store.setting('pet',{
    voice:availableVoices().includes('piper')?'piper':'chirps',follow:false,router:false,
    model:'google/gemini-2.5-flash-lite',idleMinutes:0,quietStart:22,quietEnd:8
  }));
  media.voice=()=>preferences.voice;
  media.setSpeech(preferences.speechEnabled);
  const canSearch=!!options.camera&&!robot.simulated&&presenceInstalled();
  const visits=new Visits();
  let scanning:AbortController|undefined;
  let lastSearch=Date.now();
  const searchDue=()=>Math.max(lastSearch,pet.last)+preferences.searchMinutes*60_000;
  const activity:{at:number;label:string}[]=[];
  const recordActivity=(label:string)=>{
    if(closing)return;
    activity.unshift({at:Date.now(),label});
    activity.length=Math.min(8,activity.length);
    publishVoiceState();
  };
  let lastLook:{at:number;result:'found'|'empty'|'error'}|undefined;
  let gameUntil=0;
  let napUntil=0;
  const restingNow=()=>Date.now()<napUntil||quiet(new Date().getHours(),preferences.quietStart,preferences.quietEnd);
  let idleCall=0;
  try { chat=await makeChat(robot,media,broadcast,options.provider,pet); }
  catch(error) { app.log.warn({err:error},'Chat initialization failed'); }

  const voiceLog=new VoiceLog(robot.store.db);
  let closing=false;
  let chatQueue=Promise.resolve();
  let pendingText=0,pendingVoice=0;
  const chatThinking=()=>JSON.stringify({
    type:'chat-thinking',data:pendingText>0||pendingVoice>0
  });
  const publishChatThinking=()=>{
    for(const send of sockets.values()) send(chatThinking());
  };
  const handleChat=(prompt:string,voiceId?:number,signal?:AbortSignal)=>{
    energy.set('active');
    if(voiceId===undefined) pendingText++;
    else pendingVoice++;
    publishChatThinking();
    let waiting=true;
    const stopThinking=()=>{
      if(!waiting) return;
      waiting=false;
      if(voiceId===undefined) pendingText--;
      else pendingVoice--;
      if(!closing) publishChatThinking();
    };
    chatQueue=chatQueue.then(async()=>{
      if(closing||signal?.aborted) {
        if(!closing&&voiceId!==undefined)voiceLog.status(voiceId,'error','Abgebrochen');
        stopThinking();return;
      }
      const tools=new Map<string,VoiceTool>();
      let reacted=false;
      let reply='';
      if(voiceId!==undefined) voiceLog.status(voiceId,'running');
      try {
        await chat(prompt,(type,data)=>{
          if(closing) return;
          if(type==='chat-done'||(type==='chat-delta'&&typeof data==='string'&&data.trim())) stopThinking();
          if(type==='chat-delta'||type==='chat-done') broadcast(type,data);
          if(type==='chat-delta'&&typeof data==='string') reply=(reply+data).slice(0,400);
          if(type==='tool_execution_start'||type==='tool_execution_end') {
            const {id,name,status,input,result,playedReaction}=data as VoiceTool&{playedReaction?:boolean};
            const tool={id,name,status,input,result};
            reacted ||= playedReaction===true;
            broadcast('chat-tool',tool);
            if(voiceId!==undefined) {
              tools.set(id,{...tool,input:input??tools.get(id)?.input});
              voiceLog.tools(voiceId,[...tools.values()]);
            }
          }
          if(voiceId===undefined) return;
          if(type==='chat-delta'&&typeof data==='string') voiceLog.append(voiceId,data);
        });
        if(!reacted&&!closing&&!signal?.aborted&&!media.liveTalking) {
          const reaction=/[\p{L}\p{N}]/u.test(reply)?media.speak(reply,'attention',0,signal):media.sound('attention');
          await reaction.then(clearPlaybackFault,error=>{
            if(!signal?.aborted)voiceFault=playbackFault;
            app.log.warn({err:error},'Reply reaction could not play');
          });
          if(!closing)publishVoiceState();
        }
        if(voiceId!==undefined&&!closing&&signal?.aborted)voiceLog.status(voiceId,'error','Abgebrochen');
        if(voiceId!==undefined&&!closing&&!signal?.aborted) {
          voiceLog.status(voiceId,'completed');
          pet.remember(prompt,reply);
          if(reply)offerFollow();
        }
      } catch(error) {
        const message=error instanceof Error?error.message:String(error);
        if(voiceId!==undefined&&!closing) voiceLog.status(voiceId,'error',message);
        if(!closing) {
          if(voiceId!==undefined&&!signal?.aborted){
            voiceFault='Pi-Chat konnte nicht antworten. Modell und Verbindung prüfen.';
            publishVoiceState();
          }
          broadcast('chat-error',message);
          if(!reacted) void media.sound('confused').catch(error=>app.log.warn({err:error},'Error reaction could not play'));
        }
      }
    }).catch(error=>{app.log.error({err:error},'Chat queue failed');}).finally(stopThinking);
  };

  let voiceReady=false;
  let voiceFault:string|null=null;
  const playbackFault='Antwort konnte nicht abgespielt werden. Lautsprecher testen.';
  const clearPlaybackFault=()=>{if(voiceFault===playbackFault)voiceFault=null;};
  let voicePhase:'idle'|'wake'|'capturing'|'transcribing'|'follow'='idle';
  let lastVoiceEvent:{type:'wake'|'recognized'|'empty';at:number;word?:string;source?:'local'|'openai'|'fallback'}|null=null;
  let cloudRequest:AbortController|null=null;
  let audioPaused=false;
  let wakeTestUntil=0;
  let retryVoice:ReturnType<typeof setTimeout>|undefined;
  let voiceStopping:Promise<void>|null=null;
  let stopVoice:ReturnType<typeof startVoice>|null=null;
  let followPending=false,followCount=0;
  let person=robot.store.setting('petPerson','');
  let turn:AbortController|undefined;
  let confidence:number|null=null;
  let timing:{route:string;ms:number}|null=null;
  const offerFollow=()=>{
    if(!preferences.follow||followCount>=3||closing||!listening()||energy.mode==='deep'||wakeTestUntil>Date.now())return;
    if(!voiceReady||!stopVoice){followPending=true;return;}
    if(voicePhase!=='idle')return;
    followPending=false;
    followCount++;
    stopVoice.follow(preferences.followCloud&&transcriptionMode()==='openai'&&cloudAvailable());
  };
  const listening=()=>robot.store.setting('listenForWakeWord',options.voice===true);
  const voiceLanguage=()=>robot.store.setting<VoiceLanguage>('voiceLanguage','en');
  const transcriptionMode=()=>robot.store.setting<TranscriptionMode>('transcriptionMode','local');
  const configPath=resolve(robot.store.directory,'openai-transcription.json');
  const cloudConfigSchema=z.object({
    model:transcriptionModels,
    language:transcriptionLanguages,
    apiKey:z.string().trim().min(1).max(512).regex(/^[!-~]+$/).optional()
  });
  let cloudConfig:z.infer<typeof cloudConfigSchema>={model:defaultTranscriptionModel,language:'match'};
  if(existsSync(configPath)) cloudConfig=cloudConfigSchema.parse(JSON.parse(readFileSync(configPath,'utf8')));
  const cloudKey=()=>cloudConfig.apiKey??transcriptionKey();
  const cloudAvailable=()=>!robot.simulated&&options.voice===true&&!!cloudKey();
  const wakeWordsKey=(language:VoiceLanguage)=>language==='en'?'wakeWords':'wakeWordsDe';
  const wakeWords=(language=voiceLanguage())=>robot.store.setting<string[]>(wakeWordsKey(language),
    [language==='en'?robot.store.setting('wakeWord',defaultWakeWords.en):defaultWakeWords.de]);
  let trainedWake=robot.store.setting<TrainedWake>('trainedWake',{name:'',examples:[],threshold:76,enabled:false});
  let recentMatch:{at:number;example:WakeExample}|undefined;
  const trainedWakeState=()=>({feedbackAt:recentMatch?.at,name:trainedWake.name,threshold:trainedWake.threshold,enabled:trainedWake.enabled,
    negatives:trainedWake.negatives?.length??0,examples:trainedWake.examples.length});
  const saveTrainedWake=(profile:TrainedWake)=>{
    robot.store.set('trainedWake',profile);
    trainedWake=profile;
    recentMatch=undefined;
    publishVoiceState();
  };
  let probe:AbortController|null=null, nextProbe=0;
  let cloudTest:{at:number;error:string|null}|null=null;
  const resetProbe=()=>{probe?.abort();cloudTest=null;};
  const commandLanguage=()=>cloudConfig.language==='match'?voiceLanguage():cloudConfig.language==='auto'?undefined:cloudConfig.language;
  const voiceState=()=>({cloudTest,trainedWake:trainedWakeState(),enabled:listening(),available:options.voice===true,ready:voiceReady,phase:voicePhase,lastEvent:lastVoiceEvent,
    pet:{...preferences,visionReady:visionInstalled(),tripStatus,tripActive:!!trip,person,canSearch,lastLook,activity,
      searchDue:canSearch&&preferences.searchMinutes?searchDue():null,
      resting:restingNow(),automaticDeep:energy.automaticDeep,
      searching:!!scanning,voices:availableVoices(),routerReady:!!pet.routerKey,routerSaved:existsSync(routerPath),
      chatModel:pet.chatModel??null,confidence,timing,error:voiceFault||media.speechError||pet.error,deep:energy.mode==='deep'},
    language:voiceLanguage(),languages:voiceLanguages.filter(language=>!!voiceModel(language)),
    transcriptionMode:transcriptionMode(),cloudAvailable:cloudAvailable(),
    cloudModel:cloudConfig.model,cloudLanguage:cloudConfig.language,
    cloudKeySource:cloudConfig.apiKey?'dashboard' as const:transcriptionKey()?'environment' as const:null,
    words:wakeWords(),word:wakeWords()[0]??null,candidate:robot.store.setting('wakeCandidate',null),
    tested:robot.store.setting('wakeTested',false)});
  let lastVoiceError:string|null=null;
  const publishVoiceState=()=>{
    const state=voiceState();
    broadcast('voice-state',state);
    // Pausing and resuming recognition also publishes state, including old errors.
    const error=state.pet.error;
    if(error&&error!==lastVoiceError)broadcast('voice-error',error);
    lastVoiceError=error??null;
  };
  const butlerMode=()=>/\bButler\b/i.test(robot.store.setting('companion',defaultCompanion).personality);
  const greeting=()=>butlerMode()?'Guten Tag, Sir. Womit kann ich Ihnen dienen?':'Hallo, schön dass du da bist!';
  const respond=async(text:string,id:number|undefined,follow:boolean,started:number)=>{
    const action=reflex(text);
    const de=voiceLanguage()==='de';
    const previous=turn;
    const controller=new AbortController();
    turn=controller;
    const signal=controller.signal;
    if(action==='stop'){
      robot.stop();
      media.stop();
    }
    previous?.abort();
    const {battery,charging}=robot.state().telemetry;
    const feeling=pet.feeling(battery,charging);
    const butler=de&&butlerMode();
    const short=(speech:string,mood:Reply['mood']='happy')=>({speech,mood});
    let response:Reply|undefined;
    let call:PetCall|undefined;
    if(!follow&&id!==undefined)napUntil=0;
    let route='Lokal';
    pendingVoice++;
    publishChatThinking();
    if(id!==undefined)voiceLog.status(id,'running');
    try {
      switch(action){
        case 'stop':response=short(de?'Gestoppt.':'Stopped.','attention');break;
        case 'cuddle':
          call='purr';
          response=short(de?'Mmmh. Genau da.':'Mmm. Right there.','relieve');break;
        case 'praise':
          call=pet.affection>=2?'bounce':'found';
          response=short(de?(pet.affection>=2?'Noch mal!':'Für mich? Oh!'):'For me? Oh!','happy');break;
        case 'play':
          gameUntil=Date.now()+60_000;
          call='seek';
          response=short(de?'Kuckuck! Jetzt bist du dran.':'Peekaboo! Your turn.','playful');break;
        case 'peek':{
          const playing=Date.now()<gameUntil;
          gameUntil=0;
          call=playing?'bounce':'found';
          response=short(de?(playing?'Kuckuck! Noch eine Runde?':'Da bist du ja!'):'There you are!',playing?'playful':'happy');break;
        }
        case 'seek':{
          if(follow){response=actionHint(voiceLanguage());break;}
          if(atStation()){
            response=short(de?'Hier sehe ich nur die Wand. Starte die Suchfahrt in den Audioeinstellungen.':'Please start a search trip in the dashboard.','attention');break;
          }
          if(trip||!canSearch||!freeToLook()){
            response=short(de?'Ich kann gerade nicht nachsehen.':'I can’t look right now.','confused');break;
          }
          const found=await checkPresence(signal);
          if(found===undefined){response=short(de?'Das Bild fehlt.':'No picture.','confused');break;}
          visits.observe(found);
          call=found?'found':'seek';
          response=found?short(de?'Da bist du ja!':'There you are!','happy'):
            short(de?'Huhu? Ich sehe gerade niemanden.':'Where are you?','attention');break;
        }
        case 'bye':
          if(/nacht|night/i.test(text)){napUntil=Date.now()+8*3600_000;call='sleepy';}
          gameUntil=0;
          response=short(butler?(/nacht/i.test(text)?'Eine geruhsame Nacht wünsche ich Ihnen.':'Bis später, Sir.'):de?'Bis später!':'See you!','relieve');break;
        case 'hello':response=short(butler?(person?`Guten Tag, ${person}. Zu Ihren Diensten.`:greeting()):
          de?(feeling==='bored'?'Da bist du ja wieder!':person?`Huhu, ${person}!`:pet.affection>=2?'Huhu, du!':greeting()):'Hey, good to see you!','greeting');break;
        case 'battery':response=short(battery===null?(de?'Ich sehe meinen Akkustand gerade nicht.':'Battery unknown.'):
          robot.simulated?`Simulated battery ${battery}%.`:`${Math.round(battery)} ${de?'Prozent':'percent'}.`,'attention');break;
        case 'mood':response=short(butler?({relaxed:'Ich lade gerade. Auch ein Butler braucht gelegentlich eine Pause.',
          sleepy:'Mein Akku und ich wären einer Pause nicht abgeneigt.',curious:'Bestens, danke. Was steht heute an?',
          happy:'Ausgezeichnet. Es freut mich, Sie zu sehen.',bored:'Alles ruhig. Fast schon verdächtig ruhig.'})[feeling]:
          de?({relaxed:'Ich lade gerade. Ganz gemütlich.',sleepy:'Ein bisschen müde. Mein Akku auch!',
          curious:'Ich bin neugierig. Was machen wir heute?',happy:'Ich freu mich, dass du da bist!',bored:'Zeit für ein Abenteuer, oder?'})[feeling]:
          `I feel ${feeling}.`,feeling==='sleepy'?'sad':feeling==='relaxed'?'relieve':'playful');break;
        case 'follow-person':
          if(follow){response=actionHint(voiceLanguage());break;}
          try{
            const result=await robot.vision!('follow-person',signal) as {detail:string};
            response=short(de?result.detail:'I stopped.','attention');
          }catch(error){response=short(de?String((error as Error).message):'I cannot follow right now.','confused');}
          break;
        case 'nod':case 'shake':case 'look-left':case 'look-right':
          if(follow){response=actionHint(voiceLanguage());break;}
          timing={route,ms:Date.now()-started};
          try{
            await robot.gesture!({gesture:action,intent:'request'},signal);
            response=short(de?'So?':'Like this?','playful');
          }catch{response=short(de?'Das geht gerade nicht.':'I can’t move right now.','confused');}
          break;
        default:
          if(!follow){
            const name=text.trim().match(/^(?:nenn mich|nenne mich|call me) ([\p{L}-]{2,30})[.!]?$/iu)?.[1];
            if(name){
              person=name[0].toUpperCase()+name.slice(1);
              robot.store.set('petPerson',person);
              response=short(butler?`Wie Sie wünschen, ${person}.`:de?`Alles klar, ${person}!`:`Okay, ${person}!`);
              break;
            }
          }
          if(/^(wie heiße ich|wie heisse ich|wie ist mein name|what is my name)[?!.]?$/i.test(text)&&person){
            response=short(butler?`Ich nenne Sie ${person}.`:de?`Ich nenne dich ${person}!`:`I call you ${person}!`);
            break;
          }
          route=preferences.router?'OpenRouter':'Pi · Gespräch';
          response=await pet.talk(text,voiceLanguage(),preferences,{name:robot.store.setting('robotName','XPlorer'),feeling,
            style:robot.store.setting('companion',defaultCompanion).personality},follow,signal);
          if(follow){
            if(!response){
              if(pet.error||(!pet.quick&&!(preferences.router&&pet.routerKey))){
                response=short(de?'Mein Chat ist gerade nicht erreichbar.':'My chat is unavailable right now.','confused');
              }else if(followCount<3){
                response=short(butler?'Verzeihung, könnten Sie das wiederholen?':de?'Das hab ich nicht verstanden. Sagst du es nochmal?':'I missed that. Could you say it again?','confused');
              }else{
                response=short(de?'Das habe ich leider nicht verstanden.':'Sorry, I missed that.','confused');
              }
            }
          }
      }
      signal.throwIfAborted();
      if(closing)return;
      if(!response){
        timing={route:'Pi · Agent',ms:Date.now()-started};
        publishVoiceState();
        handleChat(text,id,signal);
        return;
      }
      if(!['nod','shake','look-left','look-right'].includes(action??'')||follow)timing={route,ms:Date.now()-started};
      pet.remember(text,response.speech);
      if(id!==undefined)voiceLog.append(id,response.speech);
      broadcast('chat-delta',response.speech);
      broadcast('chat-done',null);
      if(!media.liveTalking){
        if(call&&(!media.speechEnabled||preferences.voice==='chirps'||action==='cuddle'||action==='praise'))
          await media.sound(response.mood,signal,false,call);
        else await media.speak(response.speech,response.mood,0,signal);
        clearPlaybackFault();
      }
      if(!closing&&id!==undefined)voiceLog.status(id,'completed');
      if(id!==undefined&&action!=='stop'&&action!=='bye'&&!response.requiresWake)offerFollow();
    }catch(error){
      if(!signal.aborted){
        voiceFault=playbackFault;
        app.log.warn({err:error},'Voice reply failed');
      }
      if(!closing&&id!==undefined)voiceLog.status(id,'error',signal.aborted?'Abgebrochen':'Sprachausgabe fehlgeschlagen');
    }finally{
      pendingVoice--;
      if(!closing){publishChatThinking();publishVoiceState();broadcast('voice-log',null);}
    }
  };
  const launchVoice=()=>{
    const language=voiceLanguage();
    const words=wakeWords(language);
    const trained=trainedWake.enabled?trainedWake:undefined;
    if(!hubReady||energy.mode==='deep'||energy.scheduled||trip?.automatic&&!preferences.onDock||!options.voice||!listening()||(!words.length&&!trained)||closing||stopVoice||voiceStopping||audioPaused) return;
    stopVoice=startVoice(language,words,async (detected,score,example)=>{
      const word=trained?.name===detected?detected:words.find(value=>value.toLowerCase()===detected.toLowerCase());
      if(!word||cloudRequest||audioPaused||energy.mode==='deep') return 'skip';
      energy.set('active');
      scanning?.abort();
      confidence=score??null;
      voiceFault=pet.error=null;
      timing=null;
      followPending=false;
      followCount=0;
      const testing=wakeTestUntil>Date.now();
      voicePhase='wake';
      lastVoiceEvent={type:'wake',at:Date.now(),word};
      recentMatch=!testing&&example&&trained===trainedWake&&(trained.negatives?.length??0)<8?
        {at:lastVoiceEvent.at,example}:undefined;
      publishVoiceState();
      if(testing) {
        wakeTestUntil=0;
        robot.store.set('wakeTested',true);
        broadcast('voice-test',word+' detected');
      }
      void media.sound('wake-acknowledged',undefined,true).catch(error=>{
        app.log.warn({err:error},'Wake acknowledgement could not play');
        if(!closing){voiceFault='Weckton konnte nicht abgespielt werden. Lautsprecher testen.';publishVoiceState();}
      });
      if(language!==voiceLanguage()) return 'skip';
      const capture=!testing&&listening();
      voicePhase=capture?'capturing':'idle';
      publishVoiceState();
      if(!capture) return 'skip';
      return transcriptionMode()==='openai'&&cloudAvailable()?'capture-cloud':'capture';
    },async result=>{
      if(closing||!listening()||language!==voiceLanguage()) return;
      const started=Date.now();
      let text=result.text;
      let source:'local'|'openai'|'fallback'=transcriptionMode()==='openai'&&!cloudAvailable()?'fallback':'local';
      if((result.follow&&!preferences.followCloud)||reflex(text))source='local';
      else if(result.pcm&&transcriptionMode()==='openai'&&cloudAvailable()) {
        const request=new AbortController();
        cloudRequest=request;
        voicePhase='transcribing';
        publishVoiceState();
        try {
          ({text,source}=await transcribeCommand(result,commandLanguage(),
            request.signal,{key:cloudKey(),model:cloudConfig.model}));
        } finally {cloudRequest=null;}
        if(request.signal.aborted){voicePhase='idle';if(!closing)publishVoiceState();return;}
        if(closing||!listening()||language!==voiceLanguage()) return;
      }
      voicePhase='idle';
      if(!result.follow||text)lastVoiceEvent={type:text?'recognized':'empty',at:Date.now(),word:result.follow?undefined:lastVoiceEvent?.word,source};
      publishVoiceState();
      if(!text) return;
      const id=voiceLog.add(text);
      broadcast('voice-transcript',text);
      broadcast('voice-log',null);
      void respond(text,id,!!result.follow,started);
    },ready=>{voiceReady=ready;if(!ready&&!cloudRequest) voicePhase='idle';publishVoiceState();if(ready&&followPending)offerFollow();},()=>{
      stopVoice=null;
      if(!closing&&listening()&&(wakeWords().length||trainedWake.enabled)&&!audioPaused&&!voiceStopping){
        voiceFault='Spracherkennung abgebrochen. Automatischer Neustart – bitte Weckwort wiederholen.';
        publishVoiceState();
        retryVoice=setTimeout(launchVoice,2000);
      }
    },trained,()=>{voicePhase='follow';publishVoiceState();});
  };
  const stopListening=async()=>{
    clearTimeout(retryVoice);
    if(voiceStopping) return voiceStopping;
    if(!stopVoice) return;
    voiceStopping=stopVoice();
    await voiceStopping;
    voiceStopping=null;
    launchVoice();
  };
  media.pauseVoice=async playing=>{
    audioPaused=true;
    if(playing&&voiceReady&&voicePhase==='idle'&&stopVoice&&await stopVoice.pause())return;
    await stopListening();
  };
  media.resumeVoice=()=>{
    audioPaused=false;
    if(stopVoice)stopVoice.resume();
    else launchVoice();
  };
  media.voiceLanguage=voiceLanguage;
  const limit=cpuLimit(!options.simulated&&process.env.XPLORER_CPU_LIMIT==='1');
  let cpuMHz=limit('active');
  let wakeTime=0;
  const updateHub=()=>{
    if(!controlledHub||hubTask||closing)return;
    const {signal}=hubAbort;
    const powerOn=hubTarget;
    hubTask=(async()=>{
      if(!powerOn){
        await stopListening();
        if(signal.aborted)return;
        settlePowerLoad();
        authorizeHub(false);
        switchLidarRelay(false);
        return;
      }
      switchLidarRelay(true);
      await waitForHub(hubConnected,8000,signal);
      if(signal.aborted)return;
      settlePowerLoad();
      authorizeHub(true);
      if(!rosRestarting())writeFileSync(rosRestartRequest,'',{flag:'wx'});
      const restartedAt=Date.now();
      await waitForHub(()=>!rosRestarting()&&driveReady&&!!wheels&&wheels.observedAt>restartedAt,45000,signal);
      if(signal.aborted)return;
      hubReady=true;
      if(process.env.XPLORER_MIXER_CARD)void media.setVolume(savedVolume()).catch(err=>app.log.warn({err},'Speaker volume could not be restored'));
      launchVoice();
    })().catch(err=>{
      if(signal.aborted)return;
      hubError=err instanceof Error?err.message:String(err);
      nextHubRetry=performance.now()+10000;
      app.log.warn({err},'USB hub transition failed');
    }).finally(()=>{
      hubTask=undefined;
      if(signal.aborted)updateHub();
    });
  };
  const syncHub=()=>{
    const powerOn=energy.mode!=='deep';
    if(!controlledHub||closing||hubTarget===powerOn)return;
    hubTarget=powerOn;
    hubReady=false;hubError=undefined;nextHubRetry=0;
    hubAbort.abort();hubAbort=new AbortController();
    updateHub();
  };
  const lidarIdle=()=>controlledLidar&&lidarEnabled&&energy.mode==='active'&&!lidarRequests&&!dockRecording&&
    (lidarParked||energy.settings.enabled&&energy.settings.autoLidar&&energy.settings.lidarSeconds>0&&
      performance.now()-lidarLastUse>=energy.settings.lidarSeconds*1000);
  const syncLidar=()=>{
    const on=lidarEnabled&&energy.mode==='active'&&!lidarIdle();
    if(!controlledLidar||closing||lidarPowered===on||performance.now()<nextLidarRetry)return;
    try {
      switchLidarRelay(on);
      lidarPowered=on;
      lidarStartedAt=Date.now();
      lidarError=undefined;
    } catch(err) {
      lidarPowered=undefined;
      nextLidarRetry=performance.now()+10000;
      lidarError='LiDAR-Relais konnte nicht geschaltet werden.';
      app.log.warn({err},lidarError);
    }
     lastRangeScan=null;
     robot.updateScan(null,false,true,false);
  };
  const energy=new Standby(idleSettings.parse(robot.store.setting('standby',defaults)),mode=>{
    settlePowerLoad();
    try {cpuMHz=limit(mode);}catch(err){cpuMHz=undefined;app.log.warn({err},'CPU limit unavailable');}
    if(mode==='active')wakeTime=Date.now();
    else lidarParked=true;
    if(!closing) {
      syncHub();
      syncLidar();
      if(mode==='deep')void stopListening().catch(err=>app.log.error(err));
      else launchVoice();
      broadcast('state',dashboardState());
      if(mode==='deep')scanning?.abort();
      camera.pause(mode!=='active');
    }
  });
  const stopHardware=startHardware();
  const busy=()=>Boolean(trip||teaching||teachingDock||dockRecording||gestureRun||robot.navigating||manualLease||wasDriving||drivePending||mappingBusy||mappingSession||lidarRequests||
    restorePending||
    robot.setupFloor||robot.mode==='setup'||rosRestarting()||robot.job?.status==='running'||robot.job?.status==='paused'||
    pendingVoice||pendingText||voicePhase!=='idle'||media.busy||floorBusy||cron.active||wakeTestUntil>Date.now()||
    wheels?.motorDuty?.some(d=>d!==0));
  const freeToLook=()=>!closing&&!scanning&&energy.mode!=='deep'&&!manualLease&&!wasDriving&&!mappingBusy&&
    !mappingSession&&!robot.setupFloor&&robot.mode!=='setup'&&!robot.navigating&&!gestureRun&&!teaching&&
    !teachingDock&&!dockRecording&&!floorBusy&&!restorePending&&!wheels?.motorDuty?.some(d=>d!==0);
  const checkPresence=async (cancel?:AbortSignal,automatic=false)=>{
    const controller=scanning=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(12_000),...(cancel?[cancel]:[])]);
    publishVoiceState();
    try{
      const found=await look(camera,signal).catch(async error=>{
        // On wake the camera driver can still be releasing a previous stream.
        signal.throwIfAborted();
        if(!automatic||busy()||restingNow())throw error;
        await delay(800,undefined,{signal});
        if(busy()||restingNow())throw error;
        return look(camera,signal);
      });
      signal.throwIfAborted();
      lastLook={at:Date.now(),result:found?'found':'empty'};
      return found;
    }catch(error){
      if(!closing&&!controller.signal.aborted&&!cancel?.aborted){
        lastLook={at:Date.now(),result:'error'};
        app.log.warn({err:error},'Presence check failed');
      }
    }finally{
      scanning=undefined;
      if(!closing){
        publishVoiceState();
      }
    }
  };
  const motorAwake=()=>hubReady&&energy.mode==='active'&&(!wakeTime||!options.rosSocket||
    (!!wheels&&wheels.observedAt>wakeTime));
  const movementScan=()=>{
    const scan=robot.liveScan,now=Date.now();
    return lidarEnabled&&lidarReady()&&scan?.yaw!=null&&scan.observedAt<=now&&now-scan.observedAt<=300?scan:null;
  };
  const useLidar=()=>{
    lidarParked=false;
    lidarLastUse=performance.now();
    syncLidar();
  };
  async function wakeLidarAndWait(localize:boolean,signal?:AbortSignal,departure=false){
    if(!controlledLidar)return;
    if(!lidarEnabled)throw Error('LiDAR ist in den Einstellungen ausgeschaltet.');
    lidarRequests++;
    try{
      energy.set('active');useLidar();
      await waitForHub(()=>energy.mode!=='active'||!lidarEnabled||lidarReady()&&
        (!localize||departure&&!!robot.dockDeparture||!!robot.pose&&(!departure||!robot.checkingDockScan)),
        12_000,signal??AbortSignal.timeout(12_500));
      signal?.throwIfAborted();
      if(energy.mode!=='active'||!lidarEnabled)throw Error('LiDAR wurde während des Aufweckens ausgeschaltet.');
    }catch(error){
      if(signal?.aborted)throw error;
      if(lidarReady()&&localize&&!robot.pose)throw Error('Der Roboter konnte sich nach dem Einschalten des LiDAR nicht lokalisieren.');
      throw error;
    }finally{
      lidarRequests--;
      lidarLastUse=performance.now();
    }
  }
  if(options.rosSocket&&!options.simulated)robot.prepareDock=async (signal,requirePose=true)=>{
    if(teaching||dockRecording||gestureRun||manualLease||mappingBusy||mappingSession||rosRestarting())
      throw Error('Bitte zuerst die aktuelle Fahrt, Bewegung oder Aufnahme beenden.');
    if(!lidarEnabled)throw Error('LiDAR ist in den Einstellungen ausgeschaltet.');
    energy.set('active');useLidar();
    await waitForHub(()=>closing||energy.mode!=='active'||!lidarEnabled||
      lidarReady()&&motorAwake()&&driveReady&&!wasDriving&&(!requirePose||!!robot.pose),72_000,signal);
    if(closing||energy.mode!=='active'||!lidarEnabled)throw Error('Aufwecken für die Ladefahrt abgebrochen.');
  };
  if(controlledLidar)robot.parkDockLidar=()=>{
    lidarParked=true;
    syncLidar();
  };
  robot.dockAnchorValid=()=>!!parkedDockPose&&parkedDockPose.revision===robot.revision&&
    wheels?.pose?.segment===parkedDockPose.origin.segment&&!odometryFault(wheels)&&
    wheels.motorDuty?.every(duty=>duty===0)===true&&!wasDriving;
  robot.allowJob=()=>!trip||startingTripJob;
  robot.prepareLidar=async(tool,signal)=>{
    const navigation=tool==='navigate-to'||tool==='navigate-point'||tool==='drive-distance';
    if((teaching||gestureRun||dockRecording)&&(navigation||tool==='relocalize'))throw Error('Eine Bewegung läuft oder wird aufgenommen.');
    if(navigation&&robot.dockDeparture){
      if(!lidarEnabled)throw Error('LiDAR ist in den Einstellungen ausgeschaltet.');
      return;
    }
    if(navigation||tool==='relocalize'||tool==='get-lidar-scan')await wakeLidarAndWait(navigation,signal,navigation);
  };
  if(options.rosSocket&&!options.simulated)robot.hardwareUndock=async signal=>{
    if(teachingDock||teaching||dockRecording||gestureRun||manualLease||drivePending||wasDriving||mappingBusy||mappingSession||rosRestarting())
      throw Error('Ausdocken erfordert einen freien Antrieb.');
    parkedDockPose=null;
    const guarded=!!trip;
    if(guarded){
      const fault=departureFault(.4);
      if(fault)throw Error(fault);
    }
    lidarParked=!guarded;
    energy.set('active');
    syncLidar();
    const stopped=()=>!drivePending&&!wasDriving&&!!wheels&&wheels.motorDuty?.every(duty=>duty===0)===true;
    await waitForHub(()=>motorAwake()&&driveReady&&stopped()&&!odometryFault(wheels)&&!!wheels?.velocityMode,6000,signal);
    const initial=wheels!.pose!;
    const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
    const read=()=>{
      signal.throwIfAborted();
      const fault=odometryFault(wheels);
      if(fault||!driveReady||!motorAwake()||rosRestarting()||closing||!wheels?.velocityMode||wheels.pose?.segment!==initial.segment)
        throw Error(fault??'Antrieb oder Odometrie während der Ausfahrt ausgefallen.');
      return wheels.pose;
    };
    const stop=async()=>{
      navigationDuty=[0,0];
      const after=Date.now();
      await waitForHub(()=>stopped()&&wheels!.observedAt>after,3000,signal);
    };
    wheelOnlyUndock=true;
    if(guarded)guardedExit=.4;
    try {
      const c=Math.cos(initial.yaw),s=Math.sin(initial.yaw);
      let deadline=performance.now()+10_000,progressAt=performance.now(),best=0;
      const travelled=(p:typeof initial)=>-(p.x-initial.x)*c-(p.y-initial.y)*s;
      while(true){
        const paused=await robot.waitForNavigation(signal);
        deadline+=paused;progressAt+=paused;
        const p=read(),now=performance.now(),back=travelled(p);
        const lateral=-(p.x-initial.x)*s+(p.y-initial.y)*c;
        const heading=wrap(p.yaw-initial.yaw);
        const duty=dockReverseDuty(back,lateral,heading);
        if(guarded){
          if(laneGuard)Object.assign(laneGuard,{back,lateral,yaw:heading});
          guardedExit=Math.max(.001,.4-back);
          const fault=departureFault(guardedExit);
          if(fault)throw Error(fault);
        }
        if(back>=.396)break;
        if(back>best+.003){best=back;progressAt=now;}
        if(now>deadline||now-progressAt>1700)throw Error('Ausfahrt: kein Radfortschritt.');
         navigationDuty=duty;
        await delay(35,undefined,{signal});
      }
      await stop();
      if(guarded)guardedExit=0;
      const pivot=read(),back=travelled(pivot);
       if(Math.abs(back-.40)>.016)throw Error(`Rückfahrt außerhalb der Toleranz: ${(back*100).toFixed(1)} cm.`);
       const pivotOffset=-(pivot.x-initial.x)*s+(pivot.y-initial.y)*c;
       // Accept the same corrected track at the pivot as during the reverse.
       checkDockReverseTrack(back,pivotOffset,wrap(pivot.yaw-initial.yaw));
      deadline=performance.now()+12_000;
      let turned=0,previous=pivot.yaw;
      progressAt=performance.now();best=0;
      while(true){
        const paused=await robot.waitForNavigation(signal);
        deadline+=paused;progressAt+=paused;
        const p=read(),now=performance.now();
        if(guarded){
          if(laneGuard)Object.assign(laneGuard,{back,lateral:pivotOffset,yaw:wrap(pivot.yaw-initial.yaw)+turned+wrap(p.yaw-previous)});
          const fault=departureFault(0);
          if(fault)throw Error(fault);
        }
        turned+=wrap(p.yaw-previous);previous=p.yaw;
        if(Math.hypot(p.x-pivot.x,p.y-pivot.y)>.022||turned<-.04)throw Error('Wende weicht von der Radachse ab.');
        if(turned>=Math.PI-.12)break;
        if(turned>best+.02){best=turned;progressAt=now;}
        if(now>deadline||now-progressAt>1600)throw Error('Wende: kein Radfortschritt.');
        const speed=turned<.08?100:Math.PI-turned<.22?56:75;
        navigationDuty=[-speed,speed];
        await delay(35,undefined,{signal});
      }
      await stop();
      turned+=wrap(read().yaw-previous);
      if(Math.abs(turned-Math.PI)>.07)throw Error(`Wende außerhalb der Toleranz: ${(turned*180/Math.PI).toFixed(1)}°.`);
      return {distance:back,angle:turned};
    } finally {
      navigationDuty=[0,0];
      wheelOnlyUndock=false;
      guardedExit=undefined;
      laneGuard=undefined;
    }
  };
  const gestureFault=(dock=false)=>{
    if(!options.rosSocket||options.simulated||closing||robot.mode!=='remote'||robot.setupFloor||
        mappingBusy||mappingSession||rosRestarting()||(!dock&&robot.navigating)||teachingDock||manualLease||(!dock&&dockRecording))
      return 'Fahrfreigabe für Bewegungsgeste fehlt.';
    if(!motorAwake()||!driveReady)return 'Antrieb nicht bereit.';
    const now=Date.now();
    // The recorded dock trace uses wheel odometry, including for heading.
    if(!dock&&(!imu||imu.observedAt>now||now-imu.observedAt>(gestureRun?230:280)))
      return 'Keine aktuellen Gyro-Daten.';
    return odometryFault(wheels,now);
  };
  async function waitForMovementSensors(signal?:AbortSignal){
    preparingMovement++;
    try{
      const deadline=performance.now()+700;
      for(;;){
        signal?.throwIfAborted();
        const fault=gestureFault();
        if(!fault)return;
        if(performance.now()>=deadline||!['No fresh wheel odometry','Keine aktuellen Gyro-Daten.','Antrieb nicht bereit.'].includes(fault))
          throw Error(fault);
        await delay(35,undefined,{signal});
      }
    }finally{preparingMovement--;}
  }
  async function runMovement(create:(wheels:WheelSample,imu:ImuSample)=>GestureMotion|MovementReplay|FollowMotion,
    duration:number,wake:boolean,signal?:AbortSignal,requireScan=false){
    if(options.simulated||!options.rosSocket)throw Error('Bewegungsgesten benötigen den echten Roboter.');
    if(teaching)throw Error('Bitte erst die Bewegungsaufnahme speichern oder abbrechen.');
    if(wake&&energy.mode!=='active'&&!gestureRun&&!manualLease&&!robot.navigating&&!mappingBusy&&robot.mode==='remote'){
      energy.set('active');
      if(controlledHub&&!hubReady)await hubTask;
    }
    signal?.throwIfAborted();
    await waitForMovementSensors(signal);
    signal?.throwIfAborted();
    if(trip&&!requireScan)throw Error('Bitte zuerst die Suchfahrt stoppen.');
    if(teaching||gestureRun||wasDriving||drivePending||!wheels?.motorDuty?.every(duty=>duty===0)||Math.abs(imu!.yawRate)>.10)
      throw Error('Der Roboter steht noch nicht still oder wird bereits gesteuert.');
    if(requireScan&&!movementScan())throw Error('Keine aktuelle LiDAR-Messung.');
    const capture=new MovementCapture();
    lastMovement=null;
    return new Promise((resolve,reject)=>{
      gestureRun={motion:create(wheels!,imu!),capture,deadline:performance.now()+duration,signal,scanRequired:!!movementScan(),
        finish(error,result){
          gestureRun=null;
          if(error)reject(error);
          else{if(!requireScan)lastMovement=capture.finish();resolve(result);}
        }};
    });
  }
  robot.gesture=({gesture,intent},signal)=>{
    if(robot.dockDeparture)throw Error('An der Ladestation gesperrt. Bitte zuerst ausdocken.');
    if(intent==='reaction'&&gesture!=='nod'&&gesture!=='shake')throw Error('Unbekannte Gesprächsgeste.');
    const name=robot.store.builtinMovements()[gesture];
    const learned=robot.store.taughtMovement(defaultMovementNames[gesture]!)??(name?robot.store.taughtMovement(name):undefined);
    if(learned)return runMovement(w=>new MovementReplay(learned,w),maxMovementMs+750,intent==='request',signal);
    if(!name)throw Error('Diese Geste wurde gelöscht. Du kannst sie neu aufnehmen.');
    return runMovement((w,i)=>new GestureMotion(gesture,w,i,gyroBias),4300,intent==='request',signal);
  };
  function saveTaughtMovement(name:string,recording:typeof lastMovement,replace=false){
    if(!recording)throw Error('Keine abgeschlossene Bewegung zum Speichern vorhanden.');
    if(!replace&&robot.store.taughtMovement(name))
      throw Error('Dieser Bewegungsname ist bereits vergeben.');
    robot.store.teachMovement(name,recording.steps,replace);
    movementVersion++;
    robot.emit('change');
    return {status:'completed',name,durationMs:recording.durationMs,segments:recording.steps.length};
  }
  function endTeaching(){
    teaching=null;
    robot.emit('change');
  }
  if(!options.simulated&&options.rosSocket){
    robot.replayDockRecording=async(map,recording,signal,contact)=>{
      signal.throwIfAborted();
      const start=robot.pose;
      const origin=wheels?.pose;
      const fault=gestureFault(true);
      if(fault||!start||!origin||drivePending||wasDriving||gestureRun||
        !wheels?.motorDuty?.every(duty=>duty===0))
        throw Error(fault??'Antrieb oder Position für die Wiedergabe noch nicht bereit.');
      if(!atDockRecordingStart(start,recording.start))throw new DockStartMissed();
      replayDockPose={revision:map.id,start,origin};
      const result=await new Promise<{distanceCm:number}>((resolve,reject)=>{
        const motion=new DockTraceReplay(recording.trace.map(sample=>sample.pose),{
          start,wheels:wheels!,contact,
          check:(previous,pose)=>{
            if(dockEntrySweep(previous,pose).some(point=>protectedPoint(map,point)))
              throw Error('Andocken gestoppt: Sperrzone an der aufgezeichneten Fahrspur.');
          }
        });
        gestureRun={motion,capture:new MovementCapture(),dock:true,deadline:performance.now()+120_000,signal,scanRequired:false,
          finish(error,result){
            gestureRun=null;
            if(error)reject(error);
            else resolve(result as {distanceCm:number});
          }};
      }).finally(()=>{
        replayDockPose=null;
        if(robot.pose&&wheels?.pose?.segment===origin.segment&&!odometryFault(wheels))
          parkedDockPose={revision:map.id,start:robot.pose,origin:wheels.pose};
      });
      return result.distanceCm/100;
    };
    robot.teachMovement=async({action,name,replace})=>{
      if(action==='status')return {status:teaching?'recording':'idle',canRemember:!!lastMovement};
      if(action==='cancel'){
        endTeaching();
        return {status:'cancelled'};
      }
      if(action==='start'){
        await waitForMovementSensors();
        if(teaching||gestureRun||manualLease||wasDriving||drivePending)throw Error('Bitte zuerst die laufende Bewegung beenden.');
        lastMovement=null;
        teaching={capture:new MovementCapture(),until:performance.now()+25000};
        robot.emit('change');
        return {status:'recording',maxSeconds:maxMovementMs/1000};
      }
      if(!teaching||!name)throw Error('Keine Aufnahme aktiv oder Name fehlt.');
      if(manualLease||wasDriving||drivePending||!wheels?.motorDuty?.every(duty=>duty===0))
        throw Error('Bitte die Fahrtaste loslassen und kurz warten, bis der Roboter steht.');
      const saved=saveTaughtMovement(name,teaching.capture.finish(),replace);
      endTeaching();
      return saved;
    };
    robot.rememberHardwareMovement=(name,replace)=>saveTaughtMovement(name,lastMovement,replace);
    robot.listHardwareMovements=()=>robot.store.hardwareMovements();
    robot.editHardwareMovement=({action,name,newName})=>{
      if(teaching||gestureRun)throw Error('Bitte zuerst die laufende Bewegung oder Aufnahme beenden.');
      if(action==='rename'&&!newName)throw Error('Neuer Name fehlt.');
      robot.store.editHardwareMovement(name,action==='rename'?newName!:null);
      movementVersion++;
      robot.emit('change');
      return {status:'completed'};
    };
    robot.replayHardwareMovement=(name,signal)=>{
      if(robot.dockDeparture)throw Error('An der Ladestation gesperrt. Bitte zuerst ausdocken.');
      const steps=robot.store.taughtMovement(name);
      if(steps)return runMovement(w=>new MovementReplay(steps,w),maxMovementMs+750,true,signal);
      const gesture=Object.entries(robot.store.builtinMovements())
        .find(([,label])=>label?.toLowerCase()===name.toLowerCase())?.[0] as Gesture|undefined;
      if(!gesture)throw Error('Bewegung nicht gefunden.');
      return runMovement((w,i)=>new GestureMotion(gesture,w,i,gyroBias),4300,true,signal);
    };
  }
  launchVoice();
  if(media.speechEnabled&&['piper','fips'].includes(media.voice())&&!robot.simulated)media.petVoice.warm(media.voice());
  syncHub();
  syncLidar();

  app.setErrorHandler((error,_,reply)=>{
    reply.code(error instanceof z.ZodError?400:409).send({error:error instanceof Error?error.message:String(error)});
  });
  await app.register(websocket,{options:{maxPayload:4096}});
  app.addHook('onRequest',async (req,reply)=>{
    if(!req.routeOptions.url?.startsWith('/api/')) return;
    const origin=req.headers.origin;
    if(origin) {
      let host;
      try { host=new URL(origin).host; } catch { return reply.code(403).send({error:'Invalid origin'}); }
      if(host!==req.headers.host) return reply.code(403).send({error:'Cross-origin request rejected'});
    }
    const path=req.routeOptions.url;
    if(restorePending&&req.method!=='GET')return reply.code(503).send({error:'Die Wiederherstellung wird aktiviert.'});
    if(options.openDashboard||(path==='/api/login'&&req.method==='POST')) return;
    const cookie=req.headers.cookie?.split(';').map(part=>part.trim()).find(part=>part.startsWith('xplorer='))?.slice(8);
    if(!cookie||!sessions.has(cookie)) return reply.code(401).send({error:'Sign in required'});
  });
   registerLiveAudio(app,media,()=>!options.simulated&&hubReady&&energy.mode!=='deep'&&!restorePending);
   app.addContentTypeParser(backupContentType,(_request,payload,done)=>done(null,payload));
  app.get('/api/backup/export',(_req,reply)=>{
    if(backupBusy||busy())return reply.code(409).send({error:'Der Roboter ist beschäftigt. Bitte versuche es im Leerlauf erneut.'});
    const {stream,bytes}=exportRobotBackup(robot.store);
    backupBusy=true;
    let released=false;
    const release=()=>{if(!released){released=true;backupBusy=false;}};
    reply.raw.once('finish',release);
    reply.raw.once('close',release);
    stream.once('close',release);
    return reply.type(backupContentType).header('Cache-Control','no-store').header('Content-Length',bytes)
      .header('Content-Disposition',`attachment; filename="xplorer-${new Date().toISOString().slice(0,10)}.xplorer-backup"`).send(stream);
  });
  app.post('/api/backup/restore',async(req,reply)=>{
    if(req.headers['content-type']!==backupContentType)return reply.code(415).send({error:'Bitte eine XPlorer-Backup-Datei hochladen.'});
    if(backupBusy||busy())return reply.code(409).send({error:'Der Roboter ist beschäftigt. Bitte versuche es im Leerlauf erneut.'});
    backupBusy=true;
    try {
      const staged=await stageRobotBackup(options.directory,req.body as Readable);
      try {
        if(busy())throw Error('Der Roboter ist beschäftigt. Bitte versuche es im Leerlauf erneut.');
        staged.activate();
      } catch(error) {
        staged.discard();
        throw error;
      }
      restorePending=true;
      if(options.restartAfterRestore)reply.raw.once('finish',options.restartAfterRestore);
      return reply.header('Cache-Control','no-store').send({restored:true,restarting:!!options.restartAfterRestore});
    } finally {backupBusy=false;}
  });
  app.post('/api/login',async(req,reply)=>{
    const credential=z.string().max(512);
    const login=z.union([z.object({password:credential}),z.object({token:credential})]).parse(req.body);
    if(!closeEnough('password' in login?login.password:login.token,password)) return reply.code(401).send({error:'Invalid password'});
    const id=randomUUID();
    const nextSessions=[...sessions].slice(-99).concat(id);
    const pending=sessionsPath+'.tmp';
    writeFileSync(pending,JSON.stringify(nextSessions),{mode:0o600});
    renameSync(pending,sessionsPath);
    if(sessions.size>=100) sessions.delete(sessions.values().next().value!);
    sessions.add(id);
    return reply.header('Set-Cookie','xplorer='+id+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=34560000'+(options.secureCookie?'; Secure':'')).send({ok:true});
  });
  let robotName=robot.store.setting<string>('robotName','XPlorer');
  app.post('/api/robot-name',req=>{
    const {name}=z.object({name:z.string().trim().min(1).max(32)}).parse(req.body);
    robot.store.set('robotName',name);
    robotName=name;
    return {name};
  });
  let cpuTemperature:{celsius:number;observedAt:number}|null=null;
  let nextCpuTemperatureRead=0;
  const dashboardState=()=>{
    const now=Date.now();
    if(!options.simulated&&now>=nextCpuTemperatureRead) {
      nextCpuTemperatureRead=now+500;
      try {
        const raw=readFileSync('/sys/class/thermal/thermal_zone0/temp','utf8').trim();
        const celsius=Number(raw)/1000;
        cpuTemperature=raw&&Number.isFinite(celsius)?{celsius,observedAt:now}:null;
      } catch {
        cpuTemperature=null;
      }
    }
    const checks=mappingChecks();
    return {...robot.state(),robotName,piTerminal:options.piTerminal===true,driveReady:driveReady&&motorAwake()&&!gestureRun,
       localization:options.simulated?undefined:{mode:localization.mode(now),lastFixAt:localization.lastFix,
         imuUsed:localization.imuUsed,lidarRangesAvailable:!!navigationScan()},
       teachingMovement:!!teaching,movementVersion,textureSession:mappingSession,
       texturePose:!robot.setupFloor&&robot.mode==='remote'?(robot.pose??textureEstimate(robot.revision)):null,
      energy:options.simulated?undefined:{mode:energy.mode,settings:energy.settings,cpuMHz,hubError,
        hubWaking:hubTarget===true&&!hubReady},
      lidar:controlledLidar?{enabled:lidarEnabled,powered:lidarPowered,idle:lidarIdle(),ready:lidarReady(),error:lidarError}:undefined,
      mappingChecks:checks,mappingReady:hubReady&&Object.values(checks).every(Boolean),rosRestarting:rosRestarting(),
       imu:imu&&now-imu.observedAt<1500?imu:null,imuRest:imuRest??null,cpuTemperature,
       wheels:wheels&&now-wheels.observedAt<1500?wheels:null};
  };
  app.get('/api/state',()=>({...dashboardState(),systemPower:!options.simulated}));
  app.addHook('preHandler',async req=>{
    const path=req.routeOptions.url;
    if(req.method!=='POST'||!path?.startsWith('/api/')||path.startsWith('/api/backup/')||path==='/api/energy'||path==='/api/energy/settings'||path==='/api/lidar/power'||
       ['/api/login','/api/map/navigation-preview','/api/command/list-movements','/api/media/list-media','/api/media/get-media-capabilities'].includes(req.url.split('?')[0]))return;
    energy.set('active');
    if(controlledHub&&!hubReady&&
       /^(\/api\/(command\/|media\/|chat$|map\/(capture|extend|start)|voice\/(test|capture|speaker-test|pet\/play|openai\/test)|speaker-volume))/.test(req.url)){
      await hubTask;
      if(!hubReady)throw Error('USB-Hub wird wieder verbunden. Bitte erneut versuchen.');
    }
  });
  app.post('/api/energy',req=>{
    const {mode,settings,wakeLidar}=z.object({mode:z.enum(['active','lidar','standby','deep']),settings:idleSettings.optional(),
      wakeLidar:z.boolean().default(true)}).parse(req.body);
    if(mode!=='active'&&busy())throw Error('Standby während eines laufenden Vorgangs nicht möglich.');
    if(mode==='lidar'&&(!controlledLidar||!lidarEnabled))throw Error('LiDAR-Standby ist ohne eingeschaltetes LiDAR-Relais nicht verfügbar.');
    if(settings){robot.store.set('standby',settings);energy.settings=settings;}
    if(mode==='lidar')lidarParked=true;
    energy.set(mode==='lidar'?'active':mode);
    if(mode==='active'&&wakeLidar)useLidar();else if(mode==='lidar')syncLidar();
    return dashboardState();
  });
  app.post('/api/energy/settings',req=>{
    const settings=idleSettings.parse(req.body);
    robot.store.set('standby',settings);
    energy.settings=settings;
    syncLidar();
    return dashboardState();
  });
  app.post('/api/lidar/power',req=>{
    if(!controlledLidar)throw Error('Kein LiDAR-Relais konfiguriert.');
    const {enabled}=z.object({enabled:z.boolean()}).parse(req.body);
    if(!enabled&&lidarEnabled&&busy())throw Error('LiDAR kann während eines laufenden Vorgangs nicht ausgeschaltet werden.');
    robot.store.set('lidarEnabled',enabled);
    lidarEnabled=enabled;
    if(enabled)useLidar();else syncLidar();
    return dashboardState();
  });
  app.post('/api/ros/restart',(req,reply)=>{
    const {host,origin}=req.headers;
    if(options.simulated||!options.rosSocket||!host||
      (origin!==`http://${host}`&&origin!==`https://${host}`)) {
      return reply.code(403).send({error:'ROS-Neustart ist für diese Anfrage nicht verfügbar.'});
    }
    if(mappingBusy||robot.setupFloor||robot.navigating||(manualLease&&manualLease.until>performance.now())) {
      return reply.code(409).send({error:'Beende zuerst die Aufnahme oder Fahrsteuerung.'});
    }
    try {
      writeFileSync(rosRestartRequest,'',{flag:'wx'});
    } catch(error) {
      if((error as NodeJS.ErrnoException).code==='EEXIST') {
        return reply.code(409).send({error:'Ein ROS-Neustart läuft bereits.'});
      }
      req.log.error(error);
      return reply.code(503).send({error:'ROS-Neustart konnte auf dem Pi nicht angefordert werden.'});
    }
    manualLease=null;
    return reply.code(202).send(dashboardState());
  });
  app.post('/api/system-power',async(req,reply)=>{
    const origin=req.headers.origin;
    const host=req.headers.host;
    if(options.simulated||!host||!origin||
      (origin!=='http://'+host&&origin!=='https://'+host)) {
      return reply.code(403).send({error:'System power controls are unavailable for this request'});
    }
    const {action}=z.object({action:z.enum(['poweroff','reboot'])}).parse(req.body);
    media.stop();
    robot.stop();
    await writeFile('/run/xplorer-power/'+action,'',{flag:'wx'});
    return reply.code(202).send({accepted:true});
  });
  let volumeUpdate=Promise.resolve();
  app.get('/api/battery-voltage',()=>{
    const samples=robot.store.batteryVoltageHistory();
    return {samples,range:batteryVoltageRange,forecast:forecastVoltage(samples)};
  });
  app.post('/api/battery-capacity',req=>{
    const {capacityAh}=z.object({capacityAh:z.number().min(.1).max(100).nullable()}).parse(req.body);
    robot.setBatteryCapacity(capacityAh);
    return {capacityAh};
  });
  app.get('/api/speaker-volume',()=>({percent:savedVolume()}));
  app.post('/api/speaker-volume',async req=>{
    const {percent}=z.object({percent:z.number().int().min(0).max(100)}).parse(req.body);
    const update=volumeUpdate.then(async()=>{
      await media.setVolume(percent);
      robot.store.set('speakerVolume',percent);
      try { await media.previewVolume(); }
      catch(error) {
        app.log.warn({err:error},'Speaker volume preview could not play');
        return {percent,previewFailed:true};
      }
      return {percent};
    });
    volumeUpdate=update.then(()=>{},()=>{});
    return update;
  });
  if(options.piTerminal) {
    const {registerPiTerminal}=await import('./terminal.ts');
    await registerPiTerminal(app,robot.store.directory,createRobotTools(robot,media,()=>true,true),closeEnough,recovery,
      ()=>robot.store.setting('robotName','XPlorer'));
  }
  app.get('/api/floors',()=>robot.store.floors());
  app.get('/api/floor-learning/:id',req=>{
    const {id}=z.object({id:z.uuid()}).parse(req.params);
    return learnedCarpets(patches(robot.store,id));
  });
  app.get('/api/floor-learning',()=>({enabled:!!learnFloor&&!options.simulated&&!!options.rosSocket,
    revision:robot.revision,areas:robot.revision?patches(robot.store,robot.revision):[]}));
  app.post('/api/floor-learning/reset',()=>{
    if(robot.navigating||!robot.revision)throw new Error('Stop navigation and select a map first');
    floorGeneration++;forget(robot.store,robot.revision);return {ok:true};
  });
  app.post('/api/floors',req=>{robot.store.createFloor(z.object({floor:name}).parse(req.body).floor);return robot.store.floors();});
  app.get('/api/revisions',req=>robot.store.revisions(z.object({floor:name}).parse(req.query).floor));
  app.get('/api/revision/:id',req=>robot.store.revision(z.object({id:z.uuid()}).parse(req.params).id));
  app.get('/api/maps',()=>robot.store.mapLibrary());
  async function startMapping(floor:string,base?:Revision) {
    await wakeLidarAndWait(false);
    if(rosRestarting()) throw new Error('Warte, bis der ROS-Neustart abgeschlossen ist.');
    if(mappingBusy||robot.setupFloor) throw new Error('Eine LiDAR-Aufnahme läuft bereits.');
    if(!options.simulated&&(!options.rosSocket||!mappingReady())) {
      throw new Error('SLAM benötigt kalibrierte Radencoder, Live-LiDAR und einen erreichbaren Motorcontroller.');
    }
    mappingBusy=true;
    manualLease=null;
    try {
      const extension=base?{base,start:await robot.locateForExtension(base)}:undefined;
      if(rosRestarting()||(!options.simulated&&!mappingReady())) throw new Error('LiDAR, SLAM oder Fahrsteuerung sind nicht mehr bereit.');
      if(!options.simulated&&options.rosSocket) {
        mappingSession=randomUUID();
        await mappingRequest(options.rosSocket,'/mapping/start',mappingSession);
      }
      robot.startSetup(floor,extension);
      return dashboardState();
    } finally {
      mappingBusy=false;
      if(!robot.setupFloor) stopMapping();
    }
  }
  function stopMapping() {
    setupTextures.clear();
    if(mappingSession&&options.rosSocket) {
      void mappingRequest(options.rosSocket,'/mapping/stop',mappingSession).catch(()=>{});
      mappingSession=null;
    }
  }
  async function liveMap() {
    const session=mappingSession;
    if(!session||!options.rosSocket||!robot.setupFloor) return robot.setupGrid();
    const result=await mappingRequest(options.rosSocket,'/mapping');
    if(mappingSession!==session) return null;
    robot.setupSlam=result?.session===session?result:null;
    return robot.setupGrid();
  }
  async function finishMapping(save:boolean) {
    if(mappingBusy||!robot.setupFloor) throw new Error('Diese Aufnahme läuft nicht mehr.');
    mappingBusy=true;
    manualLease=null;
    robot.stop();
    const floor=robot.setupFloor;
    try {
      if(save) {
        if(!options.simulated&&(!await liveMap()||robot.setupFloor!==floor)) {
          throw new Error('Warte, bis eine SLAM-Karte verfügbar ist.');
        }
        return robot.saveSetup([...setupTextures.values()]);
      }
      robot.setMode('remote');
      return null;
    } finally {
      mappingBusy=false;
      if(!robot.setupFloor) stopMapping();
    }
  }
  app.post('/api/map/capture',req=>{
    const {floor}=z.object({floor:name}).parse(req.body);
    if(robot.setupFloor) throw new Error('Eine LiDAR-Aufnahme läuft bereits.');
    if(robot.store.revisions(floor).length>0) throw new Error('Unter diesem Namen gibt es bereits eine Karte.');
    robot.store.createFloor(floor);
    return startMapping(floor);
  });
  app.post('/api/map/extend',req=>{
    const {id}=z.object({id:z.uuid()}).parse(req.body);
    const base=robot.store.revision(id);
    return startMapping(base.floor,base);
  });
  app.post('/api/map/start',req=>startMapping(z.object({floor:name}).parse(req.body).floor));
  app.get('/api/lidar',()=>robot.liveScan);
  app.get('/api/map/live',async(_,reply)=>await liveMap()??reply.code(404).send({error:'No live map'}));
  app.post('/api/map/capture/finish',async req=>{
    const {floor,save}=z.object({floor:name,save:z.boolean()}).parse(req.body);
    if(robot.setupFloor!==floor) throw new Error('Diese Aufnahme läuft nicht mehr.');
    const map=await finishMapping(save);
    return {map,state:dashboardState()};
  });
  app.post('/api/map/save',()=>finishMapping(true));
  app.get('/api/map/overlay',(_,reply)=>reply.header('Cache-Control','no-store').send(robot.overlay()));
  app.post('/api/map/delete',req=>{
    const {floor}=z.object({floor:name}).parse(req.body);
    if(busy()||robot.mode==='setup'||robot.state().lease)
      throw Error('Bitte zuerst die aktuelle Fahrt, Bewegung oder Aufnahme beenden.');
    robot.deleteMap(floor);
    return {maps:robot.store.mapLibrary(),state:dashboardState()};
  });
  app.post('/api/map/delete-version',req=>{
    const {floor,id}=pair.parse(req.body);
    if(robot.setupFloor||robot.navigating||robot.revision===id)throw Error('Kartenversion wird verwendet');
    robot.store.deleteRevision(floor,id);
    return {ok:true};
  });
  app.post('/api/map/restore',req=>{
    const {floor,id}=pair.parse(req.body);
    const source=robot.store.revision(id);
    if(source.floor!==floor||robot.setupFloor||robot.navigating||manualLease||robot.state().lease)throw Error('Karte oder Fahrzustand prüfen');
    const copy=robot.store.saveDraft(floor,source.grid,source.annotations,source.id);
    robot.setMode('remote');robot.store.activate(floor,copy.id);robot.select(floor);
    return {map:copy,state:robot.state()};
  });
  app.post('/api/map/activate',req=>{
    const {floor,id}=pair.parse(req.body);
    robot.setMode('remote');
    robot.store.activate(floor,id);
    robot.select(floor);
    return robot.state();
  });
  app.post('/api/map/edit',req=>{
    const {id,annotations,changes}=z.object({id:z.uuid(),annotations:z.array(annotation).max(500),
      changes:z.array(z.tuple([z.number().int().nonnegative(),z.union([z.literal(-1),z.literal(0),z.literal(100)])])).max(50_000).optional()}).parse(req.body);
    const base=robot.store.revision(id);
    const cells=[...base.grid.cells];
    for(const [index,value] of changes??[]) {
      if(index>=cells.length) throw new Error('Rasterzelle liegt außerhalb der Karte');
      cells[index]=value;
    }
    return robot.editMap(base,{...base.grid,cells},annotations);
  });
  app.post('/api/map/proposal',req=>{
    const {id,approve}=z.object({id:z.uuid(),approve:z.boolean()}).parse(req.body);
    const proposal=robot.proposals.get(id);
    if(!proposal) throw new Error('Unknown proposal');
    const base=robot.store.revision(proposal.revision);
    if(approve&&robot.store.floors().find(f=>f.name===base.floor)?.active!==base.id) throw new Error('Proposal refers to a superseded map');
    const result=approve?robot.store.annotate(base.id,[...base.annotations,proposal.zone]):{status:'dismissed'};
    robot.proposals.delete(id);
    return result;
  });
  app.post('/api/mode',req=>{robot.setMode(z.object({mode:z.enum(['remote','autonomous'])}).parse(req.body).mode);return robot.state();});
  app.post('/api/stop',()=>{
    followPending=false;
    turn?.abort();
    cloudRequest?.abort();
    if(voicePhase==='follow'||voicePhase==='capturing')void stopListening();
    media.stop();robot.stop();return robot.state();
  });
  app.post('/api/navigation/control',req=>{
    const {id,action}=z.object({id:z.uuid(),action:z.enum(['pause','resume','cancel'])}).parse(req.body);
    return robot.controlNavigation(id,action);
  });
  app.get('/api/navigation/recovery',(_,reply)=>reply.header('Cache-Control','no-store').send({transcript:recovery.transcript}));
  app.post('/api/map/navigation-preview',req=>robot.previewNavigation(req.body));
  app.post('/api/map/poi-deletion',req=>{
    const {id,approve}=z.object({id:z.uuid(),approve:z.boolean()}).parse(req.body);
    return robot.confirmPoiDeletion(id,approve);
  });
  app.post('/api/command/:tool',async req=>{
    const {tool}=z.object({tool:z.string().refine(value=>Object.hasOwn(schemas,value))}).parse(req.params);
    if(trip&&['navigate-to','navigate-point','drive-distance','dock','gesture','replay-movement','relocalize'].includes(tool))
      throw Error('Bitte zuerst die Suchfahrt stoppen.');
    schemas[tool as ToolName].parse(req.body);
    await robot.prepareLidar?.(tool as ToolName);
    return robot.command(tool as ToolName,req.body);
  });
  app.post('/api/media/:tool',req=>{
    const {tool}=z.object({tool:z.string().refine(value=>value!=='analyze-photo'&&Object.hasOwn(mediaSchemas,value))}).parse(req.params);
    return media.command(tool as MediaTool,req.body);
  });
  app.get('/api/media/file/:id',async(req,reply)=>{
    const entry=media.get(z.object({id:z.uuid()}).parse(req.params).id);
    if(!entry) return reply.code(404).send({error:'Media unavailable or expired'});
    return reply.type(entry.item.mimeType).header('Cache-Control','no-store').send(entry.bytes);
  });
  app.get('/api/media/sound/:mood',async(req,reply)=>{
    const {mood}=z.object({mood:z.enum(soundCues)}).parse(req.params);
    return reply.type('audio/wav').send(robotSound(mood));
  });
  app.get('/api/job/:id',async(req,reply)=>{
    const job=robot.jobs.get(z.object({id:z.uuid()}).parse(req.params).id);
    return job??reply.code(404).send({error:'Unknown job'});
  });
  const cron=new Cron(robot.store);
  const routines=()=>({jobs:cron.list(),zone:Intl.DateTimeFormat().resolvedOptions().timeZone,provider:options.provider,active:cron.active});
  app.get('/api/cron',(_,reply)=>reply.header('Cache-Control','no-store').send(routines()));
  app.post('/api/cron',(req,reply)=>{
    try{cron.update(req.body);return routines();}
    catch(e){return reply.code(400).send({error:e instanceof z.ZodError?'Invalid schedule or prompt':String(e)});}
  });
  const scheduler=setInterval(()=>{
    if(closing)return;
    const busy=Boolean(trip||pendingText||pendingVoice||manualLease||mappingBusy||robot.setupFloor||robot.mode==='setup'||robot.job?.status==='running'||robot.job?.status==='paused'||robot.state().lease);
    void cron.tick(Date.now(),busy,prompt=>{
      energy.set('active');
      const task=chatQueue.then(async()=>{
        if(closing||options.provider==='off')throw Error('Chat unavailable');
        await chat('[Scheduled robot task. Execute only this request. Wait for navigation to succeed before continuing. Stop on failure.]\n'+prompt,
          (type,data)=>{if(!closing&&type.startsWith('chat-'))broadcast(type,data);});
      });
      chatQueue=task.catch(()=>{});
      return task;
    },()=>closing).catch(err=>app.log.error({err},'Cron failed'));
  },5000);
  app.addHook('preClose',async()=>{clearInterval(scheduler);});
  const skills=new Skills(robot.store.directory);
  app.post('/api/skills/home-assistant/test',async(_,reply)=>{
    const result=await skills.invoke({action:'run',name:'home-assistant',args:['health']});
    const {ok,status_code}=JSON.parse(result);
    if(!ok) return reply.code(409).send({error:status_code===401?'Home Assistant rejected the token.':'Home Assistant unavailable. Check URL and connection.'});
    return {ok:true};
  });
  app.get('/api/skills',(_,reply)=>reply.header('Cache-Control','no-store').send(skills.list()));
  app.post('/api/skills',(req,reply)=>{
    try {return skills.change(req.body);}
    catch(error) {
      const message=error instanceof Error&&error.constructor===Error?error.message:'Check the skill format, URL and variable names.';
      return reply.code(400).send({error:message});
    }
  });
  const chatConfig=()=>({...robot.store.setting('chatSettings',defaultChat),models:chat.models?.()??[]});
  app.get('/api/chat/settings',chatConfig);
  app.post('/api/chat/settings',async req=>{
    const settings=chatSettings.parse(req.body);
    const task=chatQueue.then(async()=>{
      if(options.provider==='pi'&&!chat.configure)throw Error('Chat ist nicht verfügbar.');
      await chat.configure?.(settings);
      robot.store.set('chatSettings',settings);
    });
    chatQueue=task.catch(()=>{});
    await task;
    return chatConfig();
  });
  app.get('/api/companion',()=>companionSettings.parse(robot.store.setting('companion',defaultCompanion)));
  app.post('/api/docking/record',async req=>{
    const input=z.discriminatedUnion('action',[
      z.object({action:z.literal('start'),revision:z.uuid()}),
      z.object({action:z.literal('cancel'),id:z.uuid()}),
      z.object({action:z.literal('save'),id:z.uuid(),name,replace:z.boolean(),atDock:z.literal(true)})
    ]).parse(req.body);
    if(input.action==='start'){
      if(options.simulated||!robot.replayDockRecording||dockRecording||teaching||teachingDock||gestureRun||
        manualLease||drivePending||wasDriving||robot.navigating||robot.mode!=='remote'||mappingBusy||mappingSession)
        throw Error('Fahrtaste loslassen und die laufende Fahrt oder Aufnahme beenden.');
      if(!robot.store.floors().some(floor=>floor.active===input.revision))
        throw Error('Die angezeigte Karte ist nicht aktiv.');
      teachingDock=true;
      try{
        if(!lidarEnabled)throw Error('LiDAR ist in den Einstellungen ausgeschaltet.');
        parkedDockPose=null;
        await wakeLidarAndWait(true);
        await waitForHub(()=>!!movementScan()&&!odometryFault(wheels)&&localization.mode(Date.now())==='fused'&&
          wheels?.motorDuty?.every(duty=>duty===0)===true,5000,AbortSignal.timeout(5500));
        const start=robot.pose,origin=wheels?.pose;
        if(!start||!origin||robot.revision!==input.revision||robot.mode!=='remote'||robot.navigating||
          !robot.store.floors().some(floor=>floor.active===input.revision))
          throw Error('Der Roboter ist nicht auf der angezeigten aktiven Karte lokalisiert.');
        const map=robot.store.revision(input.revision);
        if(!segmentFree(map,start,start))
          throw Error('Wähle einen Startpunkt mit genug Platz für die normale Navigation.');
        const owner=randomUUID();
        dockRecording={revision:map.id,owner,start,origin,capture:new MovementCapture(),trace:[{ms:0,pose:start}],
          expires:performance.now()+120_000,lastSample:0};
        return {id:owner,start};
      }finally{teachingDock=false;}
    }
    const recording=dockRecording;
    if(!recording||recording.owner!==input.id)throw Error('Keine aktive Andockaufnahme gefunden.');
    if(input.action==='cancel'){
      dockRecording=null;
      return {status:'cancelled'};
    }
    if(recording.error)throw Error(recording.error);
    if(manualLease||drivePending||wasDriving||odometryFault(wheels)||!wheels?.motorDuty?.every(duty=>duty===0))
      throw Error('Fahrtaste loslassen und kurz warten, bis der Roboter steht.');
    const captured=recording.capture.finish(maxDockRecordingMs);
    if(!captured)throw Error('Keine gültige Fahrt aufgenommen (maximal 60 Sekunden ab der ersten Bewegung).');
    const tip=dockOdometryPose(recording.start,recording.origin,wheels);
    const trace=[...recording.trace,{ms:Math.max(captured.durationMs,recording.trace.at(-1)!.ms),pose:tip}];
    const result=robot.saveRecordedDock(recording.revision,input.name,input.replace,{start:recording.start,steps:captured.steps,trace});
    parkedDockPose={revision:result.revision,start:tip,origin:wheels.pose!};
    robot.pose=tip;
    dockRecording=null;
    return result;
  });
  app.post('/api/docking/learn',async req=>{
    const input=z.object({name,revision:z.uuid(),replace:z.boolean().default(false),poseOnly:z.boolean().default(false)}).strict().parse(req.body);
    if(teachingDock||teaching||dockRecording||gestureRun||manualLease||drivePending||wasDriving||robot.navigating)
      throw Error('Bitte zuerst die Fahrt oder Aufnahme beenden.');
    teachingDock=true;
    try {
      return await robot.learnDock(input.revision,input.name,input.replace,()=>
        closing||!driveReady||!motorAwake()||rosRestarting()||mappingBusy||manualLease||gestureRun||teaching?null:wheels,input.poseOnly);
    } finally {teachingDock=false;}
  });
  app.post('/api/docking/test',req=>{
    const input=z.object({name,revision:z.uuid(),distance:z.number().min(.08).max(.8),areaClear:z.literal(true)}).strict().parse(req.body);
    return robot.testDock(input.revision,input.name,input.distance);
  });
  app.post('/api/docking/undock',req=>{
    const {confirmedStation,odometryOnly}=z.object({
      areaClear:z.literal(true),confirmedStation:name.optional(),odometryOnly:z.boolean().default(true)
    }).strict().parse(req.body);
    if(trip||teachingDock||teaching||gestureRun||manualLease||drivePending||wasDriving||robot.navigating)
      throw Error('Bitte zuerst die Fahrt oder Aufnahme beenden.');
    return robot.undock(confirmedStation,odometryOnly);
  });
  app.post('/api/docking/settings',req=>{
    robot.setDocking(dockingSettings.parse(req.body));
    robot.emit('change');
    return robot.dockingSettings;
  });
  app.post('/api/charging/settings',req=>{
    robot.setCharging(chargingSettings.parse(req.body));
    robot.emit('change');
    return robot.chargingSettings;
  });
  app.post('/api/companion',req=>{
    const settings=companionSettings.parse(req.body);
    robot.store.set('companion',settings);
    noProgressSeconds=settings.noProgressSeconds;
    motionDistance=settings.motionDistanceCm/100;
    return settings;
  });
  app.get('/api/voice',voiceState);
  app.post('/api/voice/speaker-test',async req=>{
    const {cue}=z.object({cue:z.boolean()}).parse(req.body);
    if(robot.simulated||!savedVolume())throw Error('Bitte die Lautstärke am Roboter prüfen.');
    if(media.busy&&!media.canPlayWhileListening||voicePhase!=='idle')throw Error('Audio ist gerade belegt. Bitte kurz warten.');
    if(cue)await media.sound('wake-acknowledged');
    else {
      await media.speak(greeting(),'greeting');
      if(media.speechError)throw Error(media.speechError);
    }
    clearPlaybackFault();
    publishVoiceState();
    return {ok:true};
  });
  const atStation=()=>{
    if(robot.dockDeparture||robot.state().telemetry.charging)return true;
    const last=robot.state().lastKnownPose;
    const pose=robot.pose??(last?.revision===robot.revision?last?.pose:null);
    if(!robot.revision||!pose)return false;
    return robot.store.revision(robot.revision).annotations.some(a=>a.kind==='dock'&&a.finalApproach&&
      Math.hypot(a.approach.x-pose.x,a.approach.y-pose.y)<.2);
  };
  const tripReport=(text:string)=>{
    tripStatus=text;
    recordActivity(text);
  };
  const followLive=async(vision:Vision,first:Frame,second:Frame,signal:AbortSignal)=>{
    if(!options.rosSocket||!robot.revision||robot.mode!=='remote'||atStation()||
       robot.state().lease||legacyDrive||!wheels?.velocityMode||(robot.state().telemetry.battery??0)<30)
      throw Error('Folgen braucht eine freie Fahrposition und ausreichend Akku.');
    const map=robot.store.revision(robot.revision);
    if(!/^(erdgeschoss|eg)(?:[ _-]v?\d+)?$/i.test(map.floor)||
       robot.store.floors().find(f=>f.name===map.floor)?.active!==map.id)
      throw Error('Aktive Erdgeschosskarte erforderlich.');
    const position=()=>robot.revision===map.id&&robot.floor===map.floor&&robot.mode==='remote'&&!robot.dockDeparture&&
      localization.mode(Date.now())==='fused'&&!legacyDrive?robot.pose:null;
    if(!position())throw Error('Keine bestätigte LiDAR-Position.');
    const motion=new FollowMotion(first,second,wheels,map,position);
    const stream=new AbortController();
    const reading=AbortSignal.any([stream.signal,signal]);
    const pump=async()=>{
      try{while(!reading.aborted)motion.observe(await vision.next(camera,reading));}
      catch{motion.lost();}
    };
    void pump();
    tripReport('Ich begleite dich kurz');
    try{
      const result=await runMovement(()=>motion,11_000,false,signal,true) as {detail:string;distanceCm:number};
      await waitForHub(()=>!drivePending&&!wasDriving&&!!wheels?.motorDuty?.every(d=>d===0)&&!odometryFault(wheels),3000,signal);
      tripReport(result.detail);
      return result;
    }finally{stream.abort();}
  };
  robot.vision=async(action,cancel,seconds=0)=>{
    if(!options.camera||options.simulated||!visionInstalled())throw Error('Lokales Objektmodell fehlt.');
    if(trip||scanning||teaching||teachingDock||mappingBusy||mappingSession||manualLease||gestureRun||
       robot.navigating||robot.state().lease||dockRecording||closing||wasDriving||drivePending)
      throw Error('Roboter beschäftigt.');
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30_000),...(cancel?[cancel]:[])]);
    signal.throwIfAborted();
    const moving=action==='follow-person';
    if(moving&&atStation())throw Error('Bitte zuerst ausdocken.');
    if(moving)trip={controller,automatic:false};
    else scanning=controller;
    const vision=new Vision(boxes=>broadcast('objects',boxes));
    try{
      energy.set('active');
      if(moving){
        tripReport('Ich schaue nach dir');
        await wakeLidarAndWait(true,signal);
      }
      const first=await vision.next(camera,signal);
      const second=await vision.next(camera,signal);
      if(!moving){
        let previous=first,current=second;
        while(Date.now()-first.at<seconds*1000){
          previous=current;
          current=await vision.next(camera,signal);
        }
        return {objects:current.boxes,personConfirmed:confirmedPerson(previous,current)};
      }
      return await followLive(vision,first,second,signal);
    }catch(error){
      if(moving&&!closing)tripReport(signal.aborted?'Begleitung gestoppt':String((error as Error).message));
      throw error;
    }finally{
      vision.close();
      if(moving){trip=undefined;lastSearch=Date.now();}
      else scanning=undefined;
      if(!closing)publishVoiceState();
    }
  };
  const startTrip=(preview:boolean,automatic:boolean)=>{
    if(!canSearch||!options.rosSocket||!robot.revision||robot.mode!=='remote'||!lidarEnabled)
      throw Error('Suchfahrt braucht Kamera, LiDAR und eine aktive Erdgeschosskarte.');
    if(trip||busy()||scanning||robot.state().lease||closing)throw Error('Roboter beschäftigt.');
    const revision=robot.revision;
    const map=robot.store.revision(revision);
    const {dock}=searchMap(map);
    if(!preview&&restingNow())throw Error('Ruhezeit aktiv.');
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(preview?35_000:12*60_000)]);
    trip={controller,automatic};
    energy.set('active');
    let detector:Vision|undefined;
    let sighting:[Frame,Frame]|undefined;
    let label=preview?'Ausfahrtsprüfung':'Suchfahrt';
    const report=(text:string)=>{if(!closing)tripReport(text);};
    const validate=()=>{
      signal.throwIfAborted();
      if(closing||robot.mode!=='remote'||robot.revision!==revision||robot.floor!==map.floor||
          robot.store.floors().find(f=>f.name===map.floor)?.active!==revision||
          manualLease||mappingBusy||mappingSession||teaching||dockRecording||rosRestarting())
        throw Error('Steuerung oder Karte gewechselt.');
    };
    const stopped=()=>!drivePending&&!wasDriving&&!!wheels&&wheels.motorDuty?.every(d=>d===0)===true;
    const waitStopped=async()=>{
      await waitForHub(()=>stopped()&&!odometryFault(wheels)&&!!movementScan(),3500,signal);
      validate();
    };
    const perform=async()=>{
      report('Suche · Raumhinweise prüfen');
      const hints=await activeHints(skills,signal);
      validate();
      const target=chooseRoom(map,hints,robot.store.setting('lastSearchRoom',''));
      label=target.name+' · '+target.reason;
      report(label);
      await wakeLidarAndWait(false,signal);
      await waitForHub(()=>!!movementScan()&&motorAwake()&&driveReady&&stopped()&&!odometryFault(wheels)&&
        !!wheels?.velocityMode&&!!wheels.curveReady&&!!robot.dockDeparture,15_000,signal).catch(()=>{
          throw Error(robot.dockDeparture?'Antrieb oder Sensoren nicht bereit.':'Station nicht bestätigt.');
        });
      validate();
      const battery=robot.state().telemetry.battery;
      if(battery===null||battery<Math.max(40,robot.dockingSettings.batteryPercent+10))throw Error('Zu wenig Akkureserve für die Suche.');
      // Wait for a stable view of the taught station after waking the scanner.
      const until=Date.now()+2500;
      await waitForHub(()=>!!robot.confirmedDockReference||Date.now()>=until,3000,signal);
      validate();
      const initial=movementScan();
      if(!initial)throw Error('LiDAR fehlt.');
      const reference=robot.confirmedDockReference;
      laneGuard=reference?.name===dock.name&&reference.yaw===initial.yaw?{reference,back:0,lateral:0,yaw:0}:undefined;
      const fault=exitFault(initial,.4,Date.now(),laneGuard);
      if(!preview&&fault)throw Error(fault);
      try{checkTripMap(map,target.name,initial,laneGuard);}
      catch(error){throw Error([(error as Error).message,fault].filter(Boolean).join(' · '));}
      if(fault)throw Error('Hin- und Rückweg planbar · '+fault);
      // Route planning can take longer than a scan period on the Pi.
      // Reconfirm the dock and three fresh sweeps after it finishes.
      let last=Date.now();
      for(let i=0;i<3;i++){
        await waitForHub(()=>(movementScan()?.observedAt??0)>last&&
          (!laneGuard||robot.confirmedDockReference===laneGuard.reference),4500,signal);
        validate();
        const scan=movementScan();
        if(!scan||scan.yaw!==initial.yaw||!stopped()||odometryFault(wheels))throw Error('Ausfahrtsposition nicht bestätigt.');
        last=scan.observedAt;
        const obstruction=exitFault(scan,.4,Date.now(),laneGuard);
        if(obstruction)throw Error(obstruction);
      }
      if(!['contact','scan'].includes(robot.dockDeparture??''))throw Error('Ladekontakt oder Stationsscan fehlt.');
      if(preview){report(label+' · Vorprüfung bestanden, keine Fahrt');return;}
      if(!stopped()||restingNow()||media.busy||pendingText||pendingVoice||voicePhase!=='idle')
        throw Error('Startbedingungen nicht mehr erfüllt.');
      const travel=async(home:boolean)=>{
        validate();
        if(home&&(!robot.pose||robot.dockDeparture))throw Error('Keine eindeutige Rückfahrposition.');
        let job:Robot['job'];
        startingTripJob=true;
        try{job=robot.command(home?'dock':'navigate-to',{revision,name:home?dock.name:target.name}) as Robot['job'];}
        finally{startingTripJob=false;}
        await waitTripJob(robot,job,signal);
        if(!home)await waitStopped();
        validate();
      };
      const sound=async(call:'found'|'seek')=>{
        try{await media.sound(call==='found'?'happy':'attention',signal,false,call);}
        catch{signal.throwIfAborted();report('Lautsprecher gerade nicht verfügbar');}
      };
      const found=await searchVisit({
        report,drive:async()=>{
          report('Unterwegs · '+target.name);
          await travel(false);
          robot.store.set('lastSearchRoom',target.name);
        },
        call:()=>sound('seek'),
        look:async()=>{
          validate();
          if(!robot.pose||!stopped()||robot.dockDeparture)throw Error('Position beim Umschauen nicht bestätigt.');
          if(visionInstalled()){
            try{
              detector??=new Vision(boxes=>broadcast('objects',boxes));
              const first=await detector.next(camera,signal);
              const second=await detector.next(camera,signal);
              if(confirmedPerson(first,second)){
                if([first,second].every(frame=>frame.boxes.filter(b=>b.label==='person').length===1))
                  sighting=[first,second];
                lastLook={at:Date.now(),result:'found'};
                return true;
              }
            }catch{
              signal.throwIfAborted();
              detector?.close();detector=undefined;
              report('Objektmodell nicht verfügbar · Gesichtserkennung');
            }
          }
          return checkPresence(signal);
        },
        turn:async direction=>{
          await waitStopped();
          if(!robot.pose||robot.dockDeparture||!movementScan())throw Error('Drehung gesperrt.');
          await runMovement((w,i)=>new GestureMotion(direction,w,i,gyroBias),4300,false,signal,true);
          await waitStopped();
        },
        greet:async()=>{
          if(detector&&sighting&&preferences.followPerson&&localization.mode(Date.now())==='fused'&&
             (robot.state().telemetry.battery??0)>=30&&Date.now()-sighting[1].at<400&&sighting[1].at-sighting[0].at<=500){
            validate();
            await Promise.all([sound('found'),followLive(detector,...sighting,signal)]);
          }else{
            await sound('found');
            await delay(12_000,undefined,{signal});
          }
        },
        home:async()=>{report('Rückfahrt · '+dock.name);await travel(true);}
      },signal);
      report((found===undefined?'Kamera nicht verfügbar':found?'Jemanden gefunden':'Niemanden entdeckt')+' · '+(robot.state().telemetry.charging?'Ladekontakt bestätigt':'Andockfahrt beendet'));
    };
    void perform().catch(error=>{
      const reason=signal.aborted?(controller.signal.aborted?'gestoppt':'Zeitlimit erreicht'):String(error.message??error);
      report(label+' · '+reason);
    }).finally(()=>{
      detector?.close();
      if(!preview){lastSearch=Date.now();pet.nextIdle=lastSearch;}
      laneGuard=undefined;
      trip=undefined;
      if(!closing){launchVoice();publishVoiceState();}
    });
  };
  app.post('/api/voice/pet/trip',async req=>{
    const {action}=z.discriminatedUnion('action',[
      z.object({action:z.literal('check')}),
      z.object({action:z.literal('start'),areaClear:z.literal(true)})
    ]).parse(req.body);
    startTrip(action==='check',false);
    return voiceState();
  });
  app.post('/api/voice/pet/play',async req=>{
    const {action}=z.object({action:z.enum(['seek','cuddle','praise'])}).parse(req.body);
    if(busy()||scanning)throw Error('Bitte warte einen Moment.');
    if(action==='seek'){
      if(atStation())throw Error('Am Dock bitte die Suchfahrt verwenden.');
      if(trip||!canSearch||!freeToLook())throw Error('Kamera nicht verfügbar.');
      const found=await checkPresence();
      if(found===undefined)throw Error('Kameratest fehlgeschlagen.');
      if(!busy()&&freeToLook()){
        visits.observe(found);
        await media.sound(found?'happy':'attention',undefined,false,found?'found':'seek');
      }
    }else{
      const cuddle=action==='cuddle';
      const delighted=pet.touch();
      await media.sound(cuddle?'relieve':'happy',undefined,false,cuddle?(delighted?'found':'purr'):'bounce');
    }
    pet.last=Date.now();
    return voiceState();
  });
  app.post('/api/voice/pet',async req=>{
    const next=petSettings.parse({followPerson:preferences.followPerson,searchTrips:preferences.searchTrips,speechEnabled:preferences.speechEnabled,searchMinutes:preferences.searchMinutes,
      ...z.record(z.string(),z.unknown()).parse(req.body)});
    const {routerKey}=z.object({routerKey:z.string().trim().min(1).max(512).regex(/^[!-~]+$/).nullish()}).parse(req.body);
    if(next.speechEnabled&&!availableVoices().includes(next.voice))throw Error('Stimme nicht eingerichtet.');
    const key=routerKey===null?process.env.OPENROUTER_API_KEY:routerKey??pet.routerKey;
    if(next.router&&!key)throw Error('OpenRouter deaktivieren oder einen API-Schlüssel eingeben.');
    if(routerKey===null)rmSync(routerPath,{force:true});
    else if(routerKey){
      const temp=routerPath+'.'+randomUUID();
      try{
        writeFileSync(temp,routerKey,{flag:'wx',mode:0o600,flush:true});
        renameSync(temp,routerPath);
      }finally{rmSync(temp,{force:true});}
    }
    pet.routerKey=key;
    robot.store.set('pet',next);
    if(next.searchMinutes!==preferences.searchMinutes||next.searchTrips!==preferences.searchTrips)lastSearch=Date.now();
    if(next.idleMinutes!==preferences.idleMinutes)pet.nextIdle=Date.now();
    preferences=next;
    media.setSpeech(next.speechEnabled);
    if(!next.searchMinutes)scanning?.abort();
    if(trip?.automatic&&(!next.searchTrips||!next.searchMinutes||gestureRun?.motion instanceof FollowMotion&&!next.followPerson))robot.stop('Suchfahrten ausgeschaltet');
    pet.error=media.speechError=null;
    if(!next.follow){
      followPending=false;
      if(voicePhase==='follow')await stopListening();
    }
    publishVoiceState();
    return voiceState();
  });
  app.post('/api/voice/forget-name',()=>{
    robot.store.set('petPerson','');
    person='';
    pet.history=[];
    publishVoiceState();
    return voiceState();
  });
  app.post('/api/voice/preview',async(req,reply)=>{
    const {voice}=z.object({voice:voices}).parse(req.body);
    const sample=await media.petVoice.render(voice,greeting(),'greeting',0,AbortSignal.timeout(10000));
    return reply.type('audio/wav').header('Cache-Control','no-store').send(sample);
  });
  app.post('/api/voice/trained/false-alarm',async (req,reply)=>{
    const {at}=z.object({at:z.int()}).parse(req.body);
    if(!recentMatch||recentMatch.at!==at||Date.now()-at>=120_000)
      return reply.code(409).send({error:'Dieser Treffer ist nicht mehr aktuell.'});
    const negatives=[...(trainedWake.negatives??[]),recentMatch.example];
    saveTrainedWake({...trainedWake,negatives});
    followPending=false;
    cloudRequest?.abort();
    await stopListening();
    return voiceState();
  });
  app.post('/api/voice/trained/settings',async (req,reply)=>{
    if(!options.voice||robot.simulated) return reply.code(409).send({error:'Robot voice engine unavailable'});
    const update=z.object({name:z.string().trim().max(80),threshold:z.number().int().min(45).max(95),
      enabled:z.boolean(),clearNegatives:z.boolean().optional(),remove:z.number().int().min(0).max(7).optional()}).parse(req.body);
    if(media.busy) return reply.code(409).send({error:'Wait for the microphone to finish.'});
    const {remove,clearNegatives,...settings}=update;
    const examples=trainedWake.examples.filter((_,index)=>index!==remove);
    if(settings.enabled&&(!settings.name||examples.length<3)) {
      return reply.code(400).send({error:'Set a name and record at least three examples before enabling.'});
    }
    saveTrainedWake({...settings,examples,negatives:clearNegatives?[]:trainedWake.negatives});
    await stopListening();
    launchVoice();
    return voiceState();
  });
  app.post('/api/voice/trained/capture',async (req,reply)=>{
    if(!options.voice||robot.simulated) return reply.code(409).send({error:'Robot voice engine unavailable'});
    const {test,negative}=z.object({test:z.boolean(),negative:z.boolean().optional()}).parse(req.body);
    const profile=trainedWake;
    if(negative&&(test||profile.examples.length<3||(profile.negatives?.length??0)>=8))
      return reply.code(409).send({error:'Zuerst drei Weckwörter und maximal acht Gegenbeispiele aufnehmen.'});
    if(!negative&&(test?profile.examples.length<3:profile.examples.length>=8)) {
      return reply.code(409).send({error:test?'Record at least three examples first.':'Remove an example before recording another.'});
    }
    const stream=new PassThrough();
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    reply.raw.once('close',cancel);
    const send=(event:object)=>stream.write(JSON.stringify(event)+'\n');
    void media.captureTrainedWake(controller.signal,()=>send({type:'ready'}),test?profile:undefined)
      .then(async result=>{
        controller.signal.throwIfAborted();
        if(result.type==='wake-example') {
          if(trainedWake!==profile) throw new Error('Training settings changed. Record the example again.');
          saveTrainedWake(negative?{...profile,negatives:[...(profile.negatives??[]),result.example]}:
            {...profile,examples:[...profile.examples,result.example]});
          if(profile.enabled) await stopListening();
        }
        send(result.type==='wake-score'?{...result,threshold:profile.threshold}:{type:'recorded'});
      })
      .catch(error=>{if(!controller.signal.aborted) send({type:'error',text:error.message});})
      .finally(()=>{reply.raw.off('close',cancel);stream.end();});
    return reply.type('application/x-ndjson').header('Cache-Control','no-store').send(stream);
  });
  app.post('/api/voice/capture',(_,reply)=>{
    if(!options.voice||robot.simulated) throw new Error('Robot voice engine unavailable');
    const stream=new PassThrough();
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    reply.raw.once('close',cancel);
    const send=(event:object)=>stream.write(JSON.stringify(event)+'\n');
    void media.captureWakeWord(controller.signal,()=>send({type:'ready'}))
      .then(text=>send({type:'transcript',text}))
      .catch(error=>{if(!controller.signal.aborted) send({type:'error',text:error.message});})
      .finally(()=>{
        reply.raw.off('close',cancel);
        stream.end();
      });
    return reply.type('application/x-ndjson').header('Cache-Control','no-store').send(stream);
  });
  app.post('/api/voice/listening',async req=>{
    const {enabled}=z.object({enabled:z.boolean()}).parse(req.body);
    if(enabled&&!options.voice) throw new Error('Wake-word detection engine unavailable');
    robot.store.set('listenForWakeWord',enabled);
    if(enabled) launchVoice();
    else { recentMatch=undefined;wakeTestUntil=0;followPending=false;turn?.abort();cloudRequest?.abort(); await stopListening(); }
    publishVoiceState();
    return voiceState();
  });
  let voiceUpdate=Promise.resolve();
  const updateVoice=(action:()=>Promise<void>)=>{
    const update=voiceUpdate.then(action);
    voiceUpdate=update.catch(()=>{});
    return update;
  };
  app.post('/api/voice/transcription',req=>{
    const {mode}=z.object({mode:transcriptionModes}).parse(req.body);
    if(mode==='openai'&&!cloudAvailable()) throw new Error('OpenAI transcription is not configured on the robot');
    resetProbe();
    robot.store.set('transcriptionMode',mode);
    if(mode==='local') cloudRequest?.abort();
    publishVoiceState();
    return voiceState();
  });
  app.post('/api/voice/openai/test',async (_,reply)=>{
    const key=cloudKey();
    if(!key||!cloudAvailable()||transcriptionMode()!=='openai') return reply.code(409).send({error:'Enable OpenAI first.'});
    if(probe||Date.now()<nextProbe) return reply.code(429).send({error:'Wait a few seconds before testing again.'});
    nextProbe=Date.now()+5000;
    const request=probe=new AbortController();
    cloudTest=null;
    publishVoiceState();
    try {
      const error=await probeTranscription(commandLanguage(),cloudConfig.model,key,request.signal);
      if(!request.signal.aborted) cloudTest={at:Date.now(),error};
    } finally {probe=null;publishVoiceState();}
    return voiceState();
  });
  app.post('/api/voice/openai',(req,reply)=>{
    const update=cloudConfigSchema.extend({apiKey:cloudConfigSchema.shape.apiKey.nullable()}).safeParse(req.body);
    if(!update.success) return reply.code(400).send({error:'Enter a valid API key and choose a supported model and language.'});
    const {apiKey,model,language}=update.data;
    const next={model,language,apiKey:apiKey===null?undefined:apiKey??cloudConfig.apiKey};
    const tempPath=configPath+'.'+randomUUID();
    try {
      writeFileSync(tempPath,JSON.stringify(next),{flag:'wx',mode:0o600,flush:true});
      renameSync(tempPath,configPath);
    } finally {rmSync(tempPath,{force:true});}
    resetProbe();
    cloudConfig=next;
    if(!cloudKey()&&transcriptionMode()==='openai') robot.store.set('transcriptionMode','local');
    cloudRequest?.abort();
    publishVoiceState();
    return voiceState();
  });
  app.post('/api/voice/language',async req=>{
    const {language}=z.object({language:voiceLanguageSchema}).parse(req.body);
    if(!options.voice||!voiceModel(language)) throw new Error('This local voice model is not installed');
    await updateVoice(async()=>{
      if(language===voiceLanguage()) return;
      if(!robot.simulated) await checkWakeWord('',language);
      resetProbe();
      robot.store.set('voiceLanguage',language);
      cloudRequest?.abort();
      robot.store.set('wakeCandidate',null);
      robot.store.set('wakeTested',false);
      wakeTestUntil=0;
      recentMatch=undefined;
      lastVoiceEvent=null;
      await stopListening();
      launchVoice();
      publishVoiceState();
    });
    return voiceState();
  });
  app.post('/api/voice/words',async (req,reply)=>{
    const input=z.object({
      action:z.enum(['add','remove']),
      language:voiceLanguageSchema.optional(),
      word:z.string().trim().transform(value=>value.replace(/\s+/g,' '))
        .pipe(z.string().max(80).regex(/^\p{L}+(?:'\p{L}+)?(?: \p{L}+(?:'\p{L}+)?)*$/u,
          'Use words supported by the installed voice model'))
    }).safeParse(req.body);
    if(!input.success) return reply.code(400).send({error:input.error.issues[0]?.message??'Invalid wake word'});
    const {action,word}=input.data;
    await updateVoice(async()=>{
      const language=voiceLanguage();
      if(input.data.language&&input.data.language!==language) throw new Error('The active voice language changed. Try again.');
      const current=wakeWords(language);
      const others=current.filter(value=>value.toLowerCase()!==word.toLowerCase());
      const exists=current.length!==others.length;
      if(action==='add'&&exists||action==='remove'&&!exists) return;
      if(action==='add'&&options.voice&&!robot.simulated) await checkWakeWord(word,language);
      robot.store.set(wakeWordsKey(language),action==='add'?[...current,word]:others);
      await stopListening();
      launchVoice();
      publishVoiceState();
    });
    return voiceState();
  });
  app.get('/api/logs/voice',(req,reply)=>{
    const {before}=z.object({before:z.coerce.number().int().positive().default(Number.MAX_SAFE_INTEGER)}).parse(req.query);
    return reply.header('Cache-Control','no-store').send(voiceLog.list(before));
  });
  app.post('/api/media/play-sound',req=>{
    const {sound}=z.object({sound:z.enum(soundCues)}).parse(req.body);
    return media.sound(sound);
  });
  app.post('/api/voice/test',()=>{
    if(!robot.store.setting('wakeCandidate',null)) throw new Error('Stage a wake word first');
    if(voiceReady) {
      wakeTestUntil=Date.now()+15_000;
      return {status:'Listening for the configured wake words for 15 seconds'};
    }
    if(!robot.simulated) throw new Error('Wake-word detection engine unavailable');
    robot.store.set('wakeTested',true);
    return {status:'simulated detection'};
  });
  app.post('/api/voice/confirm',async()=>{
    if(!robot.store.setting('wakeTested',false)) throw new Error('Test the candidate first');
    const language=voiceLanguage();
    const candidate=robot.store.setting('wakeCandidate',defaultWakeWords[language]);
    const words=wakeWords();
    if(!words.some(word=>word.toLowerCase()===candidate.toLowerCase())) {
      robot.store.set(wakeWordsKey(language),[...words,candidate]);
      await stopListening();
      launchVoice();
      publishVoiceState();
    }
    robot.store.set('wakeCandidate',null);
    robot.store.set('wakeTested',false);
    return {status:'confirmed'};
  });
  app.post('/api/chat',async(req,reply)=>{
    const {prompt}=z.object({prompt:z.string().trim().min(1).max(4000)}).parse(req.body);
    if(['cuddle','praise','play','peek','seek'].includes(reflex(prompt)??'')){
      if(busy()||scanning)throw Error('Bitte warte einen Moment.');
      void respond(prompt,undefined,false,Date.now());
    }else void handleChat(prompt);
    return reply.code(202).send({accepted:true});
  });
  app.get('/api/camera',async(_,reply)=>{
    if(!options.camera) return reply.code(404).send({error:'Camera is disabled'});
    reply.hijack();
    camera.attach(reply.raw);
  });
  app.get('/api/map/textures/:revision',(req,reply)=>{
    const {revision}=z.object({revision:z.uuid()}).parse(req.params);
    const frames=revision===mappingSession?[...setupTextures.values()].map(({jpeg,...frame})=>frame):robot.store.mapTextures(revision);
    return reply.header('Cache-Control','no-store').send(frames);
  });
  app.get('/api/map/textures/:revision/:id',(req,reply)=>{
    const {revision,id}=z.object({revision:z.uuid(),id:z.uuid()}).parse(req.params);
    const jpeg=revision===mappingSession?[...setupTextures.values()].find(frame=>frame.id===id)?.jpeg:
      robot.store.mapTextureImage(revision,id);
    if(!jpeg)return reply.code(404).send();
    return reply.type('image/jpeg').send(Buffer.from(jpeg));
  });
  app.post('/api/map/textures/remove',req=>{
    const {revision,id}=z.object({revision:z.uuid(),id:z.uuid()}).parse(req.body);
    if(revision===mappingSession){
      for(const [slot,frame] of setupTextures)if(frame.id===id)setupTextures.delete(slot);
    }else robot.store.deleteMapTexture(revision,id);
    return {removed:id};
  });
  app.post('/api/map/camera-sample',async(req,reply)=>{
    if(!options.camera||options.simulated) return reply.code(404).send({error:'Camera is disabled'});
    const target=z.object({revision:z.uuid().nullable(),floor:name.nullable(),recording:z.boolean().optional(),previousSlot:z.string().max(80).optional(),
      replace:z.uuid().optional()}).parse(req.body);
    const session=mappingSession;
    const floor=robot.setupFloor;
    const revision=robot.revision;
    if(mappingBusy||target.floor!==floor||(!floor&&(!revision||revision!==target.revision)))
      return reply.code(409).send({error:'Die Aufnahmekarte ist nicht mehr aktiv.'});
    try {
      await wakeLidarAndWait(!floor&&!target.recording);
      if(floor) await liveMap();
      const {jpeg,receivedAt,sample}=await camera.snapshotWith(()=>{
        const state=robot.state();
        let pose=floor?state.setupPose:state.pose;
        const odom=wheels?.pose,scan=movementScan();
        const estimate=!pose&&target.recording&&!floor?textureEstimate(revision):null;
        if(estimate&&revision&&odom&&scan&&!robot.navigating){
          if(textureMatcher?.revision!==revision)
            textureMatcher={revision,match:scanMatcher(robot.store.revision(revision).grid)};
          pose=textureMatcher.match(scan,estimate)?.pose??null;
          if(pose)textureAnchor={revision,segment:odom.segment,alignment:mapAlignment(pose,{x:odom.x,y:odom.y,heading:odom.yaw})};
        }
        return {pose,
          unchanged:!mappingBusy&&session===mappingSession&&floor===robot.setupFloor&&revision===robot.revision};
      });
      if(!sample.unchanged)return reply.code(409).send({error:'Die Aufnahmekarte ist nicht mehr aktiv.'});
      if(!sample.pose&&target.recording)return reply.send({frame:null,waitingForPose:true});
      if(!sample.pose)return reply.code(409).send({error:'Keine Position im selben Kartenbezug verfügbar.'});
      const {x,y,heading}=sample.pose;
      const slot=[Math.round(x/.55),Math.round(y/.55),((Math.round(heading/(Math.PI/6))%12)+12)%12].join(':');
      if(slot===target.previousSlot)return reply.send({frame:null,session});
      const source=floor?robot.state().setupBase:revision;
      const saved=source?robot.store.mapTextures(source):[];
      if(target.replace&&(floor||!saved.some(frame=>frame.id===target.replace&&frame.slot===slot)))
        return reply.code(409).send({error:'Für diese Aufnahme muss der Roboter wieder ungefähr am ursprünglichen Ort stehen und in dieselbe Richtung schauen.'});
      const slots=new Set([...saved.map(frame=>frame.slot),...setupTextures.keys()]);
      if(slots.size>=maxMapTextures&&!slots.has(slot))
        return reply.code(409).send({error:`${maxMapTextures.toLocaleString('de-DE')} Kamerapositionen erreicht. Lösche alte Aufnahmen, um weitere hinzuzufügen.`});
      const frame={id:randomUUID(),slot,pose:sample.pose,receivedAt};
      if(floor)setupTextures.set(slot,{...frame,jpeg});
      else robot.store.saveMapTexture(revision!,frame,jpeg);
      return reply.header('Cache-Control','no-store').send({frame,grid:floor?robot.setupGrid():undefined});
    } catch(error) {
      return reply.code(503).send({error:error instanceof Error?error.message:String(error)});
    }
  });
  app.get('/api/live',{websocket:true},socket=>{
    const id=randomUUID();
    const send=(message:string)=>{if(socket.readyState===1&&socket.bufferedAmount<128_000) socket.send(message);};
    sockets.set(id,send);
    socket.on('message',(message:Buffer)=>{
      try {
         const {linear,angular,setupFloor,speed,dockCreep,joystick}=drive.parse(JSON.parse(String(message)));
        if(!options.simulated) {
          if(!linear&&!angular) {
            if(manualLease?.id===id) manualLease=null;
            return;
          }
           if(joystick&&(setupFloor||dockCreep||robot.mode!=='remote'||robot.dockDeparture||robot.state().telemetry.charging)){
             if(manualLease?.id===id)manualLease=null;
             throw Error('Joystick gesperrt. Bitte zuerst ausdocken und die Fernsteuerung aktivieren.');
           }
           energy.set('active');
           const dock=dockCreep===true&&!setupFloor;
           if(dock){
             if(!lidarEnabled)throw Error('Kriechgang braucht eingeschalteten LiDAR.');
             useLidar();
           }
          if(!motorAwake()||mappingBusy||rosRestarting()||(setupFloor??null)!==robot.setupFloor) return;
          if(setupFloor)useLidar();
          if(trip||robot.navigating||teachingDock||gestureRun) throw new Error('Stop the current movement before driving manually');
          if(setupFloor&&(!mappingReady()||!robot.setupSlam?.pose)) return;
          if(!driveReady) throw new Error('Motor controller is not responding');
          const now=performance.now();
          if(manualLease&&manualLease.until>now&&manualLease.id!==id) throw new Error('Another controller is driving');
          if(teaching?.controller&&teaching.controller!==id)throw Error('Ein anderer Controller nimmt gerade auf.');
          if(teaching)teaching.controller=id;
          const profile=setupFloor?(speed==='normal'?'normal':'slow'):(speed??defaultDriveSpeed);
           const [normalLeft,normalRight]=joystick?joystickWheelDuty(linear,angular,speed):manualWheelDuty(linear,angular,profile,
             legacyDrive||!options.simulated&&!wheels?.velocityMode);
           if(dock&&!movementScan())return;
           if(dock&&!wheels?.velocityMode)throw Error('Kriechgang braucht geregelte Räder.');
           const scale=dock?(linear?68:56)/Math.max(Math.abs(normalLeft),Math.abs(normalRight)):1;
           const left=Math.round(normalLeft*scale),right=Math.round(normalRight*scale);
          if(!manualLease&&(left||right))robot.dockActivity();
           manualLease={id,left,right,until:now+200,dock};
          if(lidarPowered)lidarLastUse=now;
          return;
        }
        if(mappingBusy||(setupFloor??null)!==robot.setupFloor) return;
        const limits=joystick?driveSpeeds[speed??'slow']:driveSpeeds.fast;
        robot.drive(id,linear*(limits.maxDuty/driveSpeeds.fast.maxDuty),angular*(limits.pivotDuty/driveSpeeds.fast.pivotDuty));
      } catch(error) { send(JSON.stringify({type:'drive-error',data:error instanceof Error?error.message:String(error)})); }
    });
    const disconnect=()=>{
      if(manualLease?.id===id) manualLease=null;
      if(teaching?.controller===id)endTeaching();
      robot.release(id);sockets.delete(id);
    };
    socket.on('close',disconnect);
    socket.on('error',disconnect);
    send(JSON.stringify({type:'state',data:dashboardState()}));
    send(chatThinking());
    send(JSON.stringify({type:'drive-authorized',data:true}));
  });
  robot.on('change',()=>{
    if(!robot.setupFloor&&mappingSession&&!mappingBusy) {
      manualLease=null;
      stopMapping();
    }
    broadcast('state',dashboardState());
  });
  robot.on('stop',()=>{
    trip?.controller.abort();
    scanning?.abort();
    gestureRun?.finish(Error('Bewegungsgeste gestoppt.'));
    if(teaching)endTeaching();
    manualLease=null;
    navigationDuty=[0,0];
  });
  robot.on('navigation-pause',()=>{navigationDuty=[0,0];});
  const timer=setInterval(()=>{
    if((checkDockPower||robot.needsDockPowerCheck)&&!busy()){
      checkDockPower=false;
      if(robot.chargingSettings.detectUnderLoad&&lidarPowered)robot.parkDockLidar?.();
    }
    const docking=dockRecording;
    if(docking){
      const now=performance.now();
      if(now>=docking.expires||robot.mode!=='remote'||robot.revision!==docking.revision)dockRecording=null;
      else if(docking.first!==undefined&&!docking.error){
        if(odometryFault(wheels)||wheels?.pose?.segment!==docking.origin.segment)
          docking.error='Radodometrie während der Aufnahme unterbrochen.';
        else if(now-docking.first>maxDockRecordingMs&&(wasDriving||manualLease))
          docking.error='Aufgezeichnete Fahrt ist länger als 60 Sekunden.';
        else if(wheels!.observedAt!==docking.lastSample&&now-docking.first<=maxDockRecordingMs){
          const pose=dockOdometryPose(docking.start,docking.origin,wheels!);
          const previous=docking.trace.at(-1)!;
          const ms=Math.round(now-docking.first);
          for(const point of dockEntrySweep(previous.pose,pose).slice(1))
            docking.trace.push({ms,pose:point});
          docking.lastSample=wheels!.observedAt;
        }
      }
    }
    robot.tick();
    if(teaching&&performance.now()>=teaching.until)endTeaching();
    if(!options.rosSocket||options.simulated||drivePending) return;
    if(!driveReady||!motorAwake()||closing||mappingBusy||rosRestarting()||(robot.setupFloor&&!mappingReady())||
      (manualLease&&manualLease.until<=performance.now())) manualLease=null;
    // A recovered connection must not replay the last nonzero drive command.
    if(robot.navigating&&activeDrive){
      try{activeDrive.refresh.check(wheels,navigationScan(),Date.now(),driveReady&&!activeDrive.stopRequired);}
      catch(error){activeDrive.error=error;}
      if(activeDrive.error||activeDrive.refresh.pending)navigationDuty=[0,0];
    }
    if(robot.navigating&&(robot.job?.status!=='running'||!hubReady||!driveReady||closing||rosRestarting()||
      (wheelOnlyUndock?odometryFault(wheels):!robot.pose||navigationFault(wheels,navigationScan())))){
      navigationDuty=[0,0];
    }
    if(guardedExit!==undefined&&robot.navigating){
      const fault=departureFault(guardedExit);
      if(fault)robot.stop(fault);
    }
    let [left,right]=robot.navigating
      ?navigationDuty
      :[manualLease?.left??0,manualLease?.right??0];
    const gesture=gestureRun;
    if(gesture){
      left=right=0;
      try{
        gesture.signal?.throwIfAborted();
        if(gesture.dock&&robot.job?.status!=='running')throw Error('Aufgezeichnete Andockfahrt gestoppt.');
        const fault=gestureFault(gesture.dock);
        if(fault)throw Error(fault);
        const now=performance.now();
        if(now>=gesture.deadline)throw Error('Zeitgrenze für Bewegungsgeste erreicht.');
        const scan=gesture.dock?null:movementScan();
        if(!scan&&gesture.scanRequired)throw Error('LiDAR-Messung während der Bewegung unterbrochen.');
        const next=gesture.motion.update(wheels!,imu!,scan,now);
        if(next.duty)[left,right]=next.duty;
        else gesture.finish(undefined,next.result);
      }catch(error){gesture.finish(error);}
    }
    const run=robot.navigating?activeDrive:null;
    if(run&&(run.stopRequired||legacyDrive||!wheels?.curveReady))left=right=0;
    const dockDrive=!!(run?.corner||run?.dockExit||gesture?.dock||manualLease?.dock);
    if(dockDrive&&!wheels?.velocityMode)left=right=0;
    // Keep the dock exit's low-speed correction. With the new firmware,
    // an ordinary manual straight command keeps its heading on the ESP32.
    if(!gesture&&!manualLease?.dock&&!legacyDrive&&(run?.dockExit||
      process.env.XPLORER_ESP_LINE_HOLD!=='1'&&!robot.navigating&&manualLease))
      [left,right]=lineHold.update(left,right,wheels,Date.now());
    else lineHold.update(0,0,null,0);
    const curve=!!run&&!run.corner&&left>0&&right>0&&left!==right;
    if(legacyDrive) {
      // Older bridges use different commands for encoder-balanced straight driving.
      if(left===right&&Math.abs(left)===108) left=right=Math.sign(left)*90;
      if(left===right&&Math.abs(left)===144) left=right=Math.sign(left)*120;
      left=limitWheelDuty(left,legacyDriveLimit);
      right=limitWheelDuty(right,legacyDriveLimit);
    }
    if(!left&&!right&&!wasDriving&&!run?.stopRequired) return;
    wasDriving=Boolean(left||right);
    drivePending=true;
    const recording=teaching;
    const sentAt=performance.now();
    writeManualDrive(options.rosSocket,left,right,(limited,accepted)=>{
      legacyDrive ||= limited;
      if(accepted){
        gesture?.capture.observe(left,right,sentAt);
        if(docking&&docking===dockRecording&&!gesture&&!robot.navigating&&!docking.error){
          if(left||right)docking.first??=sentAt;
          docking.capture.observe(left,right,sentAt);
        }
        if(recording&&recording===teaching&&!run){
          if(left||right)recording.first??=sentAt;
          recording.capture.observe(left,right,sentAt);
          if(recording.first!==undefined&&sentAt-recording.first>maxMovementMs)endTeaching();
        }
      }else if(recording&&recording===teaching)endTeaching();
      if(!accepted&&docking&&docking===dockRecording)docking.error='Motorbefehl während der Aufnahme nicht bestätigt.';
      if(gesture&&!accepted){
        wasDriving=true;
        if(gesture===gestureRun)gesture.finish(Error('Motorbefehl nicht bestätigt.'));
      }
      if(run&&!accepted)wasDriving=true;
      if(run&&run===activeDrive){
        if(!accepted){
          if(dockDrive)run.error=Error('Ladefahrt gestoppt: Motorbefehl nicht bestätigt.');
          if(!run.stopRequired)console.warn('Navigation: Motorbefehl nicht bestätigt; warte auf Quittung für Stopp');
          run.stopRequired=true;
          navigationDuty=[0,0];
          try{run.refresh.check(wheels,robot.liveScan,Date.now(),false);}
          catch(error){run.error=error;}
        }else if(!left&&!right&&run.stopRequired){
          run.stopRequired=false;
          run.stoppedAt=Date.now();
        }
      }
      drivePending=false;
    },curve,dockDrive);
  },35);
  robot.on('greeting',text=>{broadcast('greeting',text);void media.sound('greeting').catch(()=>{});});
  robot.on('dock-contact',()=>{
    if(!robot.chargingSettings.relieveSound)return;
    void media.sound('relieve').catch(error=>app.log.warn({err:error},'Dock contact reaction could not play'));
  });
  let lastResting=restingNow();
  let spontaneousSound=false;
  const companion=setInterval(()=>{
    media.expire();
    if(!closing&&recentMatch&&Date.now()-recentMatch.at>=120_000){
      recentMatch=undefined;
      publishVoiceState();
    }
    if(hubError&&performance.now()>=nextHubRetry){hubError=undefined;updateHub();}
    if(!closing)robot.dockingTick(busy());
    const now=Date.now();
    const searchDueNow=canSearch&&preferences.searchMinutes>0&&now>=searchDue();
    const soundDue=!!options.voice&&preferences.idleMinutes>0&&now-Math.max(pet.last,pet.nextIdle)>=preferences.idleMinutes*60000;
    if(!options.simulated&&!closing){
      const previous=energy.mode;
      const docked=robot.state().telemetry.charging===true;
      const keepMic=docked&&preferences.onDock&&listening()&&!!options.voice;
      // A scheduled wake powers the hub. Only a separate trip can request motion.
      const due=!restingNow()&&(searchDueNow||soundDue)&&(docked||atStation());
      const dockTask=due||energy.scheduled&&(!!scanning||spontaneousSound);
      energy.tick(busy(),performance.now(),keepMic,dockTask);
      if(previous==='deep'&&energy.mode!=='deep')recordActivity('Automatisch aufgewacht');
      else if(previous!=='deep'&&energy.mode==='deep')recordActivity('Automatischer Tiefstandby');
      else if(previous!==energy.mode)publishVoiceState();
      if(lastResting!==restingNow()){
        lastResting=restingNow();
        publishVoiceState();
      }
    }
    const peaceful=()=>!closing&&!busy()&&freeToLook()&&!restingNow()&&hubReady;
    if(searchDueNow&&peaceful()&&atStation()){
      lastSearch=now;
      if(preferences.searchTrips){
        try{startTrip(false,true);}
        catch(error){tripReport(String((error as Error).message));}
      }else recordActivity('Am Dock · Suchfahrten ausgeschaltet');
    }else if(searchDueNow&&peaceful()){
      const {battery,charging}=robot.state().telemetry;
      lastSearch=now;
      if(charging||battery!==null&&battery>=25){
        void checkPresence(undefined,true).then(async found=>{
          if(closing||!preferences.searchMinutes)return;
          if(found===undefined)return recordActivity(lastLook?.result==='error'?'Kamerafehler':'Suche unterbrochen');
          recordActivity(found?'Gesicht im Blickfeld':'Niemand im Blickfeld');
          if(!peaceful())return;
          if(visits.observe(found)){
            pet.nextIdle=Date.now();
            spontaneousSound=true;
            try{await media.sound('happy',undefined,false,'found');}
            finally{spontaneousSound=false;}
            recordActivity('Freudetriller gespielt');
          }
        }).catch(error=>{recordActivity('Begrüßung fehlgeschlagen');app.log.warn({err:error},'Greeting failed');});
      }else recordActivity('Suche pausiert · Akku niedrig oder unbekannt');
    }else if(soundDue&&peaceful()){
      pet.nextIdle=now;
      const {battery,charging}=robot.state().telemetry;
      const sleepy=battery!==null&&battery<20&&!charging;
      const calls:PetCall[]=charging?['purr','seek','sleepy']:['seek','bounce','purr'];
      const call=sleepy?'sleepy':calls[idleCall++%calls.length];
      spontaneousSound=true;
      void media.sound(call==='seek'?'attention':call==='bounce'?'playful':'relieve',undefined,false,call)
        .then(()=>recordActivity(({purr:'Geschnurrt',seek:'Neugierig gerufen',sleepy:'Gegähnt',bounce:'Gejubelt',found:'Begrüßt'})[call]))
        .catch(()=>recordActivity('Wiedergabe fehlgeschlagen'))
        .finally(()=>{spontaneousSound=false;});
    }
    if(controlledLidar){
      if(trip||activeDrive||mappingBusy||mappingSession||robot.setupFloor||
        robot.mode==='setup'||robot.job?.status==='running'||robot.job?.status==='paused')lidarLastUse=performance.now();
      syncLidar();
    }
    if(energy.mode!=='active')return;
    robot.companionTick();
     void robot.proposeChanges(()=>closing||!!manualLease||mappingBusy||rosRestarting()||!!pendingText||!!pendingVoice||!!cron.active||
       !options.simulated&&localization.mode(Date.now())!=='fused')
      .catch(err=>app.log.error({err},'LiDAR review failed'));
  },1000);
  let lastState=0;
  const telemetry=setInterval(()=>{
    const now=performance.now();
    if(!sockets.size||now-lastState<(energy.mode==='active'?0:energy.mode==='deep'?950:550))return;
    lastState=now;
    broadcast('state',dashboardState());
  },200);
  app.addHook('preClose',async()=>{closing=true;hubAbort.abort();await hubTask;energy.set('active');});
  app.addHook('preClose',async()=>{closing=true;trip?.controller.abort();scanning?.abort();turn?.abort();stopMapping();cloudRequest?.abort();media.stop();media.petVoice.close();camera.close();});
   app.addHook('onClose',async()=>{clearInterval(timer);clearInterval(telemetry);clearInterval(companion);stopHardware();localization.close();await stopListening();await volumeUpdate;media.clear();robot.stop();robot.store.db.close();});
  const assetTypes={glb:'model/gltf-binary',js:'text/javascript',css:'text/css',png:'image/png',woff2:'font/woff2'};
  const root=resolve('dist');
  if(existsSync(resolve(root,'index.html'))) {
    for(const url of [easyAlias,...Object.values(dashboardViews)]) {
      app.get(url,(_,reply)=>reply.type('text/html').send(createReadStream(resolve(root,'index.html'))));
    }
    app.get('/robot-model',(_,reply)=>reply.type('text/html').send(createReadStream(resolve('docs/assembly/XPlorer-Konstruktionsverzeichnis.html'))));
    app.get('/assets/:file',(req,reply)=>{
      const {file}=z.object({file:z.string().regex(/^[A-Za-z0-9_-]+\.(js|css|png|woff2|glb)$/)}).parse(req.params);
      const extension=file.slice(file.lastIndexOf('.')+1) as keyof typeof assetTypes;
      const path=resolve(root,'assets',file);
      if(!existsSync(path)) return reply.code(404).send();
      return reply.type(assetTypes[extension])
        .header('Cache-Control','public, max-age=31536000, immutable').send(createReadStream(path));
    });
  }
  return {app,robot};
}
