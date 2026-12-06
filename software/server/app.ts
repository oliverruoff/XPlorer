import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import {createReadStream,existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {resolve} from 'node:path';
import {z} from 'zod';
import {createRobotTools,makeChat} from '../agent/chat.ts';
import {startVoice} from './voice.ts';
import {pollHardware,type ImuSample} from './hardware.ts';
import {Media} from './media.ts';
import {mediaSchemas,soundCues,type MediaTool} from './media-schema.ts';
import {robotSound} from './sounds.ts';
import {Camera} from './camera.ts';
import {Robot} from './robot.ts';
import {annotation,companionSettings,defaultCompanion,name,schemas,type ToolName} from './schema.ts';
import {Store} from './store.ts';

type Options={directory:string;token:string;simulated:boolean;provider:string;camera?:boolean;secureCookie?:boolean;rosSocket?:string;voice?:boolean;openDashboard?:boolean;piTerminal?:boolean;imuRest?:string};
const pair=z.object({floor:name,id:z.uuid()});
const drive=z.object({linear:z.number().min(-.15).max(.15),angular:z.number().min(-.7).max(.7)});
const closeEnough=(a:string,b:string)=>{
  const left=Buffer.from(a),right=Buffer.from(b);
  return left.length===right.length&&timingSafeEqual(left,right);
};

export async function createApp(options:Options) {
  if(!options.openDashboard&&options.token.length<16) throw new Error('Set XPLORER_TOKEN to at least 16 characters');
  const app=Fastify({bodyLimit:256_000});
  const imuRest=z.tuple([z.number(),z.number(),z.number()]).safeParse(options.imuRest?.split(',').map(Number)).data;
  const robot=new Robot(new Store(options.directory),options.simulated);
  if(options.simulated&&!robot.store.floors().length) robot.store.createFloor('Ground Floor');
  let imu:ImuSample|null=null;
  const stopHardware=options.rosSocket&&!options.simulated?pollHardware(options.rosSocket,(power,sample)=>{
    robot.power=power;
    imu=sample;
  }):()=>{};
  const sockets=new Map<string,(message:string)=>void>();
  const sessions=new Set<string>();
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
  let chat=async (_prompt:string)=>{ throw new Error('Chat provider unavailable'); };
  try { chat=await makeChat(robot,media,broadcast,options.provider) as typeof chat; }
  catch(error) { app.log.warn({err:error},'Chat initialization failed'); }

  const handleChat=async(prompt:string)=>{
    try { await chat(prompt); }
    catch(error) {
      broadcast('chat-error',error instanceof Error?error.message:String(error));
      void media.sound('confused').catch(()=>{});
    }
  };

  let voiceReady=false;
  let wakeTestUntil=0;
  let closing=false;
  let stopVoice:(()=>Promise<void>)|null=null;
  const launchVoice=()=>{
    if(!options.voice||closing||stopVoice) return;
    stopVoice=startVoice(async()=>{
      const testing=wakeTestUntil>Date.now();
      if(testing) {
        wakeTestUntil=0;
        robot.store.set('wakeTested',true);
        broadcast('voice-test','Explorer detected');
      }
      try { await media.sound('wake-acknowledged',undefined,true); }
      catch { return false; }
      return !testing&&options.provider!=='off';
    },text=>{
      broadcast('voice-transcript',text);
      void handleChat(text);
    },ready=>{voiceReady=ready;});
  };
  media.pauseVoice=async()=>{
    const active=stopVoice;
    stopVoice=null;
    await active?.();
  };
  media.resumeVoice=launchVoice;
  launchVoice();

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
    if(options.openDashboard||(req.routeOptions.url==='/api/login'&&req.method==='POST')) return;
    const cookie=req.headers.cookie?.split(';').map(part=>part.trim()).find(part=>part.startsWith('xplorer='))?.slice(8);
    if(!cookie||!sessions.has(cookie)) return reply.code(401).send({error:'Sign in required'});
  });
  app.post('/api/login',async(req,reply)=>{
    const {token}=z.object({token:z.string().max(512)}).parse(req.body);
    if(!closeEnough(token,options.token)) return reply.code(401).send({error:'Invalid access token'});
    const id=randomUUID();
    if(sessions.size>=100) sessions.delete(sessions.values().next().value!);
    sessions.add(id);
    return reply.header('Set-Cookie','xplorer='+id+'; HttpOnly; SameSite=Strict; Path=/'+(options.secureCookie?'; Secure':'')).send({ok:true});
  });
  const dashboardState=()=>({...robot.state(),piTerminal:options.piTerminal===true,
    imu:imu&&Date.now()-imu.observedAt<1500?imu:null,imuRest:imuRest??null});
  const powerClients=new Set((process.env.XPLORER_POWER_CLIENTS??'').split(',').map(ip=>ip.trim()).filter(Boolean));
  const canControlPower=(peer:string|undefined)=>!options.simulated&&powerClients.has(peer?.replace(/^::ffff:/,'')??'');
  app.get('/api/state',req=>({...dashboardState(),systemPower:canControlPower(req.raw.socket.remoteAddress)}));
  app.post('/api/system-power',async(req,reply)=>{
    const origin=req.headers.origin;
    const host=req.headers.host;
    if(!canControlPower(req.raw.socket.remoteAddress)||!host||!origin||
      (origin!=='http://'+host&&origin!=='https://'+host)) {
      return reply.code(403).send({error:'System power controls are unavailable for this client'});
    }
    const {action}=z.object({action:z.enum(['poweroff','reboot'])}).parse(req.body);
    media.stop();
    robot.stop();
    await writeFile('/run/xplorer-power/'+action,'',{flag:'wx'});
    return reply.code(202).send({accepted:true});
  });
  let volumeUpdate=Promise.resolve();
  app.get('/api/speaker-volume',()=>({percent:savedVolume()}));
  app.post('/api/speaker-volume',async req=>{
    const {percent}=z.object({percent:z.number().int().min(0).max(100)}).parse(req.body);
    const update=volumeUpdate.then(async()=>{
      await media.setVolume(percent);
      robot.store.set('speakerVolume',percent);
    });
    volumeUpdate=update.catch(()=>{});
    await update;
    return {percent};
  });
  if(options.piTerminal) {
    const {registerPiTerminal}=await import('./terminal.ts');
    await registerPiTerminal(app,options.directory,createRobotTools(robot,media,()=>true),closeEnough);
  }
  app.get('/api/floors',()=>robot.store.floors());
  app.post('/api/floors',req=>{robot.store.createFloor(z.object({floor:name}).parse(req.body).floor);return robot.store.floors();});
  app.get('/api/revisions',req=>robot.store.revisions(z.object({floor:name}).parse(req.query).floor));
  app.get('/api/revision/:id',req=>robot.store.revision(z.object({id:z.uuid()}).parse(req.params).id));
  app.post('/api/map/start',req=>{robot.startSetup(z.object({floor:name}).parse(req.body).floor);return robot.state();});
  app.get('/api/map/live',async(_,reply)=>{
    if(robot.mode!=='setup'||!robot.simulated) return reply.code(404).send({error:'No live map'});
    const {demoGrid}=await import('./planning.ts');
    return demoGrid();
  });
  app.post('/api/map/save',()=>robot.saveSetup());
  app.post('/api/map/activate',req=>{
    const {floor,id}=pair.parse(req.body);
    robot.setMode('remote');
    robot.store.activate(floor,id);
    robot.select(floor);
    return robot.state();
  });
  app.post('/api/map/edit',req=>{
    const {id,annotations}=z.object({id:z.uuid(),annotations:z.array(annotation).max(500)}).parse(req.body);
    return robot.store.annotate(id,annotations);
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
  app.post('/api/stop',()=>{media.stop();robot.stop();return robot.state();});
  app.post('/api/command/:tool',req=>{
    const {tool}=z.object({tool:z.string().refine(value=>Object.hasOwn(schemas,value))}).parse(req.params);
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
  app.get('/api/companion',()=>robot.store.setting('companion',defaultCompanion));
  app.post('/api/companion',req=>{
    const settings=companionSettings.parse(req.body);
    robot.store.set('companion',settings);
    return settings;
  });
  app.get('/api/voice',()=>({word:robot.store.setting('wakeWord','Explorer'),candidate:robot.store.setting('wakeCandidate',null),tested:robot.store.setting('wakeTested',false),ready:voiceReady}));
  app.post('/api/voice/test',()=>{
    if(!robot.store.setting('wakeCandidate',null)) throw new Error('Stage a wake word first');
    if(voiceReady) {
      wakeTestUntil=Date.now()+15_000;
      return {status:'Listening for Explorer for 15 seconds'};
    }
    if(!robot.simulated) throw new Error('Wake-word detection engine unavailable');
    robot.store.set('wakeTested',true);
    return {status:'simulated detection'};
  });
  app.post('/api/voice/confirm',()=>{
    if(!robot.store.setting('wakeTested',false)) throw new Error('Test the candidate first');
    robot.store.set('wakeWord',robot.store.setting('wakeCandidate','Explorer'));
    robot.store.set('wakeCandidate',null);
    robot.store.set('wakeTested',false);
    return {status:'confirmed'};
  });
  app.post('/api/chat',async(req,reply)=>{
    const {prompt}=z.object({prompt:z.string().trim().min(1).max(4000)}).parse(req.body);
    void handleChat(prompt);
    return reply.code(202).send({accepted:true});
  });
  app.get('/api/camera',async(_,reply)=>{
    if(!options.camera) return reply.code(404).send({error:'Camera is disabled'});
    reply.hijack();
    camera.attach(reply.raw);
  });
  app.get('/api/live',{websocket:true},socket=>{
    const id=randomUUID();
    const send=(message:string)=>{if(socket.readyState===1&&socket.bufferedAmount<128_000) socket.send(message);};
    sockets.set(id,send);
    socket.on('message',(message:Buffer)=>{
      try {
        const {linear,angular}=drive.parse(JSON.parse(String(message)));
        robot.drive(id,linear,angular);
      } catch(error) { send(JSON.stringify({type:'drive-error',data:error instanceof Error?error.message:String(error)})); }
    });
    const disconnect=()=>{robot.release(id);sockets.delete(id);};
    socket.on('close',disconnect);
    socket.on('error',disconnect);
    send(JSON.stringify({type:'state',data:dashboardState()}));
  });
  robot.on('change',()=>broadcast('state',dashboardState()));
  const timer=setInterval(()=>robot.tick(),35);
  robot.on('greeting',text=>{broadcast('greeting',text);void media.sound('greeting').catch(()=>{});});
  const companion=setInterval(()=>{robot.companionTick();media.expire();},1000);
  const telemetry=setInterval(()=>broadcast('state',dashboardState()),200);
  app.addHook('preClose',async()=>{closing=true;media.stop();camera.close();});
  app.addHook('onClose',async()=>{clearInterval(timer);clearInterval(telemetry);clearInterval(companion);stopHardware();await media.pauseVoice();await volumeUpdate;media.clear();robot.stop();robot.store.db.close();});
  const root=resolve('dist');
  if(existsSync(resolve(root,'index.html'))) {
    app.get('/',(_,reply)=>reply.type('text/html').send(createReadStream(resolve(root,'index.html'))));
    app.get('/robot-model',(_,reply)=>reply.type('text/html').send(createReadStream(resolve('docs/assembly/XPlorer-Konstruktionsverzeichnis.html'))));
    app.get('/assets/:file',(req,reply)=>{
      const {file}=z.object({file:z.string().regex(/^[A-Za-z0-9_-]+\.(js|css)$/)}).parse(req.params);
      const path=resolve(root,'assets',file);
      if(!existsSync(path)) return reply.code(404).send();
      return reply.type(file.endsWith('.js')?'text/javascript':'text/css')
        .header('Cache-Control','public, max-age=31536000, immutable').send(createReadStream(path));
    });
  }
  return {app,robot};
}
