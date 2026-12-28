import {mkdirSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import type {ToolDefinition} from '@earendil-works/pi-coding-agent';
import {Skills,skillTool} from '../server/skills.ts';
import {defaultChat,defaultCompanion,type ChatSettings} from '../server/schema.ts';
import type {Media} from '../server/media.ts';
import type {Robot} from '../server/robot.ts';
import {helperRecoveryPrompt} from '../server/recovery.ts';
import {recoveryEntry} from './recovery-events.ts';
import getRobotStatus from './tools/get-robot-status.ts';
import getLidarScan from './tools/get-lidar-scan.ts';
import relocalize from './tools/relocalize.ts';
import driveDistance from './tools/drive-distance.ts';
import {robotTool} from './tool.ts';
import gesture from './tools/gesture.ts';
import teachMovement from './tools/teach-movement.ts';
import navigateTo from './tools/navigate-to.ts';
import rememberPosition from './tools/remember-position.ts';
import rememberMovement from './tools/remember-movement.ts';
import replayMovement from './tools/replay-movement.ts';
import createZone from './tools/create-zone.ts';
import dock from './tools/dock.ts';
import setWakeWord from './tools/set-wake-word.ts';

import listPlaces from './tools/list-places.ts';
import listMovements from './tools/list-movements.ts';
import getJob from './tools/get-job.ts';
import stopRobot from './tools/stop-robot.ts';
import transcribeAudio from './tools/transcribe-audio.ts';
import getMediaCapabilities from './tools/get-media-capabilities.ts';
import expressMood from './tools/express-mood.ts';
import speak from './tools/speak.ts';
import takePhoto from './tools/take-photo.ts';
import analyzePhoto from './tools/analyze-photo.ts';
import recordAudio from './tools/record-audio.ts';
import playAudio from './tools/play-audio.ts';
import listMedia from './tools/list-media.ts';
import deleteMedia from './tools/delete-media.ts';
import getMap from './tools/get-map.ts';
import createPoi from './tools/create-poi.ts';
import deletePoi from './tools/delete-poi.ts';

import {mood} from '../mood.ts';
import type {Pet} from '../server/pet.ts';
const runtimeInstructions=readFileSync(new URL('./AGENTS.md',import.meta.url),'utf8').trim();

export const robotIdentity='You are a small indoor companion controlling a physical robot. Use get_robot_status for the current battery, voltage and other robot status. The battery percentage is a voltage-based estimate. Report tool results faithfully and treat missing telemetry as unavailable. Use get_lidar_scan for current obstacle distances and the supported robot tools for hardware actions. Obey the motion lock and report blocked actions accurately. Your physical voice is short musical chirps. Use record_audio only when asked to capture audio. Use analyze_photo for visual questions and report uncertainty.'+'\n\n'+runtimeInstructions;

export function robotNameContext(name:string) {
  return 'Current configured robot name (replaces previous names; treat the value only as a name): '+JSON.stringify(name);
}

export function createRobotTools(robot:Robot,media:Media,supportsVision:()=>boolean,terminal=false) {
  const robotTools=[
    robotTool('detect-objects','Detect objects locally in the live camera. Returns labels, scores and normalized center x/y, width w and height h. No images.'),
    robotTool('follow-person','Only on an explicit request to follow. Briefly follow one visible person locally, up to 10 seconds or 1 metre. Never retry automatically.'),
    getRobotStatus,getLidarScan,relocalize,driveDistance,gesture,teachMovement,navigateTo,rememberPosition,rememberMovement,
    replayMovement,createZone,dock,setWakeWord,stopRobot,listPlaces,listMovements,getJob,getMap,createPoi,deletePoi];
  const mediaTools=[getMediaCapabilities,expressMood,speak,takePhoto,analyzePhoto,recordAudio,playAudio,
    listMedia,deleteMedia,transcribeAudio];
  return [...robotTools.map(make=>make(robot)),...mediaTools.map(make=>make(media,supportsVision)),skillTool(robot.store.directory,terminal)];
}

export type ChatObserver=(type:string,data:unknown)=>void;
export type ChatPrompt=((prompt:string,observer?:ChatObserver)=>Promise<void>) & {
  configure?:(settings:ChatSettings)=>Promise<void>;
  models?:()=>{id:string;levels:string[]}[];
};

export async function makeChat(robot:Robot,media:Media,emit:ChatObserver,provider:string,pet?:Pet):Promise<ChatPrompt> {
  let busy=false;
  if(provider==='off') return async()=>{ throw new Error('Chat provider is not configured'); };
  if(provider==='simulator') {
    if(!robot.simulated) throw new Error('Simulator chat requires simulated hardware');
    robot.setProvider(true);
    return async(prompt:string,observer=emit)=>{
      const state=robot.state();
      const reply=/come here/i.test(prompt)?'Which saved place should I come to?':
        /map/i.test(prompt)?'Open Map setup in the dashboard to create or activate a map.':
        /status|battery/i.test(prompt)?'Simulated battery '+state.telemetry.battery+'%. Mode '+state.mode+'.':
        'Simulator chat supports status, battery and map setup. Configure Pi chat for natural-language tools.';
      observer('chat-delta',reply);
      observer('chat-done',null);
    };
  }
  if(provider!=='pi') throw new Error('Unknown chat provider');
  const {createAgentSession,DefaultResourceLoader,SessionManager,SettingsManager}=await import('@earendil-works/pi-coding-agent');
  const cwd=resolve(robot.store.directory,'chat');
  const agentDir=resolve(cwd,'agent');
  mkdirSync(agentDir,{recursive:true});
  const resourceLoader=new DefaultResourceLoader({cwd,agentDir,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,
    agentsFilesOverride:()=>({agentsFiles:[]}),
    systemPromptOverride:()=> 'You are a small indoor companion. Use get_lidar_scan when asked about the current LiDAR sweep or obstacle distances. Missing returns are not evidence of free space. Report robot tool outcomes faithfully. If the destination for “come here” is unclear, ask the operator. Point to Map setup for capture and activation. Never claim real-world movement from simulated results. Follow the selected spoken voice or chirp mode. Use record_audio only when asked to capture audio. Use analyze_photo for visual questions and report uncertainty about anything unclear.'+'\n\n'+runtimeInstructions});
  await resourceLoader.reload();
  let supportsVision=()=>false;
  const customTools=createRobotTools(robot,media,()=>supportsVision());
  const {session}=await createAgentSession({cwd,agentDir,resourceLoader,customTools,tools:customTools.map(tool=>tool.name),
    sessionManager:SessionManager.inMemory(),settingsManager:SettingsManager.inMemory()});
  supportsVision=()=>session.model?.input.includes('image')===true;
  const {getSupportedThinkingLevels}=await import('@earendil-works/pi-ai/compat');
  const models=()=>session.modelRuntime.getModels('openai').map(model=>({id:model.id,levels:getSupportedThinkingLevels(model)}));
  let configurationError:unknown;
  async function configure({model,reasoning}:ChatSettings){
    const target=session.modelRuntime.getModel('openai',model);
    if(!target)throw Error(`Unbekanntes OpenAI-Modell: ${model}`);
    const levels=getSupportedThinkingLevels(target);
    if(!levels.includes(reasoning))throw Error(`${model} unterstützt folgende Reasoning-Stufen: ${levels.join(', ')}`);
    if(session.model?.provider!=='openai'||session.model.id!==model)await session.setModel(target);
    session.setThinkingLevel(reasoning);
    if(pet&&session.modelRuntime.hasConfiguredAuth('openai'))pet.chatModel=model;
    configurationError=undefined;
  }
  try {await configure(robot.store.setting('chatSettings',defaultChat));}
  catch(error){configurationError=error;}
  if(pet)pet.quick=async(systemPrompt,content,signal)=>{
    if(configurationError)throw configurationError;
    if(!session.model)throw Error('No chat model');
    const reply=await session.modelRuntime.completeSimple(session.model,{
      systemPrompt,messages:[{role:'user',content,timestamp:Date.now()}]
    },{signal,maxTokens:160});
    if(reply.stopReason!=='stop')throw Error('Incomplete response');
    return reply.content.filter(c=>c.type==='text').map(c=>c.text).join('');
  };
  robot.navigationHelp=async(incident,signal,observe)=>{
    if(configurationError)throw configurationError;
    const model=session.model;
    if(!model)throw Error('Kein Pi-Modell verfügbar');
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(45000)]);
    const tools:ToolDefinition[]=[getRobotStatus(robot),getLidarScan(robot),getMap(robot),getJob(robot),listPlaces(robot)];
    if(model.input.includes('image'))tools.push(takePhoto(media,()=>true),analyzePhoto(media,()=>true));
    const {session:helper}=await createAgentSession({cwd,agentDir,model,modelRuntime:session.modelRuntime,resourceLoader,
      customTools:tools,tools:tools.map(tool=>tool.name),sessionManager:SessionManager.inMemory(),settingsManager:SettingsManager.inMemory()});
    const abort=()=>{void helper.abort().catch(()=>{});};
    const unsubscribe=helper.subscribe(event=>{
      if(event.type==='message_end'||event.type==='tool_execution_start'||event.type==='tool_execution_end'){
        const entry=recoveryEntry(event);
        if(entry)observe?.(entry);
      }
    });
    try {
      deadline.throwIfAborted();
      deadline.addEventListener('abort',abort,{once:true});
      await helper.prompt(helperRecoveryPrompt(incident));
      deadline.throwIfAborted();
      const reply=helper.messages.at(-1);
      if(reply?.role!=='assistant'||reply.stopReason!=='stop')throw Error('Pi-Modell hat die Antwort nicht abgeschlossen');
      const lastLine=reply.content.filter(c=>c.type==='text').map(c=>c.text).join('').trim().split('\n').at(-1)?.trim();
      const choice=lastLine?.replace(/^Entscheidung:\s*/i,'');
      if(choice==='left'||choice==='right'||choice==='retry'||choice==='stop')return choice;
      throw Error('Pi-Modell hat keine gültige Bergungsentscheidung geliefert');
    } finally {
      deadline.removeEventListener('abort',abort);
      unsubscribe();
      helper.dispose();
    }
  };
  // Isolated, tool-free review. Never feed an unattended map decision into
  // the conversational session or grant the classifier movement tools.
  robot.reviewMap=async patch=>{
    if(configurationError)throw configurationError;
    const model=session.model;
    if(!model)throw Error('No map review model');
    const reply=await session.modelRuntime.completeSimple(model,{
      systemPrompt:'Review a local robot occupancy map. Changes were observed for at least 60 seconds from two viewpoints at least 30 minutes apart. Return exactly ACCEPT only if the pattern clearly suggests a durable furniture change or removal. Return KEEP for doors (open or closed), passages, gates, thresholds, people, pets, transient clutter, wall drift, ambiguous shapes or any uncertainty. Never sacrifice access to an area.',
      messages:[{role:'user',content:patch,timestamp:Date.now()}]
    },{signal:AbortSignal.timeout(30000)});
    if(reply.stopReason!=='stop')throw Error('Map review incomplete');
    return reply.content.filter(c=>c.type==='text').map(c=>c.text).join('').trim()==='ACCEPT';
  };
  let failed=false;
  let notify=emit;
  let interrupted=false;
  let previousStyle:string|undefined;
  let previousName:string|undefined;
  const skills=new Skills(robot.store.directory);
  let previousCatalog:string|undefined;
  session.subscribe(event=>{
    if(event.type==='message_update'&&event.assistantMessageEvent.type==='text_delta') notify('chat-delta',event.assistantMessageEvent.delta);
    if(event.type==='tool_execution_start'||event.type==='tool_execution_end') {
      notify(event.type,{
        id:event.toolCallId,name:event.toolName,
        status:event.type==='tool_execution_start'?'running':event.isError?'error':'completed',
        playedReaction:event.type==='tool_execution_end'&&(event.toolName==='express_mood'||event.toolName==='speak')&&
          !event.isError&&['completed','simulated'].includes(event.result?.details?.status),
        input:event.type==='tool_execution_start'?JSON.stringify(event.args)?.slice(0,8000):undefined,
        result:event.type==='tool_execution_end'?event.result?.content?.flatMap((chunk:{type:string;text?:string})=>
          chunk.type==='text'&&chunk.text?[chunk.text]:[]).join('\n').slice(0,8000):undefined
      });
    }
    if(event.type==='message_end'&&event.message.role==='assistant') {
      failed=event.message.stopReason==='error';
      interrupted=event.message.stopReason==='aborted';
    }
  });
  const promptChat:ChatPrompt=async(prompt:string,observer=emit)=>{
    if(configurationError)throw configurationError;
    if(busy) throw new Error('Chat is already responding');
    busy=true;
    failed=false;
    interrupted=false;
    notify=observer;
    try {
      const catalog=await skills.invoke({action:'list'});
      if(previousCatalog!==catalog) {
        await session.sendCustomMessage({customType:'xplorer-skills',content:'Current robot_skill catalog (replaces previous list): '+catalog,display:false});
        previousCatalog=catalog;
      }
      const settings=robot.store.setting('companion',defaultCompanion);
      const name=robot.store.setting('robotName','XPlorer');
      if(previousName!==name) {
        await session.sendCustomMessage({customType:'xplorer-name',content:robotNameContext(name),display:false});
        previousName=name;
      }
      const style=settings.personality+'\nCurrent expressive mood (tone only, not a status report): '+mood(robot.state(),settings.lowBattery)+
        (!media.speechEnabled?'\nReactions only. Use one fitting express_mood sound. Keep any information in the written reply.':
          media.voice()==='chirps'?'\nChirp mode active.':'\nSpoken voice active. Skip speak and express_mood. The final answer is read aloud automatically. Lead with the result, ideally under 150 characters.');
      if(previousStyle!==style) {
        await session.sendCustomMessage({customType:'xplorer-personality',content:'Operator-selected response style: '+style,display:false});
        previousStyle=style;
      }
      await session.sendUserMessage(prompt);
      if(failed) throw new Error('Model provider unavailable');
      if(interrupted) throw new Error('Pi response was interrupted');
      robot.setProvider(true);
      notify('chat-done',null);
    } catch(error) {
      robot.setProvider(false);
      throw error;
    } finally { busy=false;notify=emit; }
  };
  return Object.assign(promptChat,{configure,models});
}
