import {mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {defaultCompanion} from '../server/schema.ts';
import type {Media} from '../server/media.ts';
import type {Robot} from '../server/robot.ts';
import getRobotStatus from './tools/get-robot-status.ts';
import relocalize from './tools/relocalize.ts';
import driveDistance from './tools/drive-distance.ts';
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
import takePhoto from './tools/take-photo.ts';
import analyzePhoto from './tools/analyze-photo.ts';
import recordAudio from './tools/record-audio.ts';
import playAudio from './tools/play-audio.ts';
import listMedia from './tools/list-media.ts';
import deleteMedia from './tools/delete-media.ts';

export const robotIdentity='You are XPlorer, a small indoor companion controlling a physical robot. Use get_robot_status for the current battery, voltage and other robot status. The battery percentage is a voltage-based estimate. Report tool results faithfully and treat missing telemetry as unavailable. Use the supported robot tools for hardware actions. Obey the motion lock and report blocked actions accurately. Your physical voice is short musical chirps. Use express_mood sparingly. Use record_audio only when asked to capture audio. Use analyze_photo for visual questions and report uncertainty.';

export function createRobotTools(robot:Robot,media:Media,supportsVision:()=>boolean) {
  const robotTools=[getRobotStatus,relocalize,driveDistance,navigateTo,rememberPosition,rememberMovement,
    replayMovement,createZone,dock,setWakeWord,stopRobot,listPlaces,listMovements,getJob];
  const mediaTools=[getMediaCapabilities,expressMood,takePhoto,analyzePhoto,recordAudio,playAudio,
    listMedia,deleteMedia,transcribeAudio];
  return [...robotTools.map(make=>make(robot)),...mediaTools.map(make=>make(media,supportsVision))];
}

export async function makeChat(robot:Robot,media:Media,emit:(type:string,data:unknown)=>void,provider:string) {
  let busy=false;
  if(provider==='off') return async()=>{ throw new Error('Chat provider is not configured'); };
  if(provider==='simulator') {
    if(!robot.simulated) throw new Error('Simulator chat requires simulated hardware');
    robot.setProvider(true);
    return async(prompt:string)=>{
      const state=robot.state();
      const reply=/come here/i.test(prompt)?'Which saved place should I come to?':
        /map/i.test(prompt)?'Open Map setup in the dashboard to create or activate a map.':
        /status|battery/i.test(prompt)?'Simulated battery '+state.telemetry.battery+'%. Mode '+state.mode+'.':
        'Simulator chat supports status, battery and map setup. Configure Pi chat for natural-language tools.';
      emit('chat-delta',reply);
      emit('chat-done',null);
    };
  }
  if(provider!=='pi') throw new Error('Unknown chat provider');
  const {createAgentSession,DefaultResourceLoader,SessionManager,SettingsManager}=await import('@earendil-works/pi-coding-agent');
  const cwd=resolve(robot.store.directory,'chat');
  const agentDir=resolve(cwd,'agent');
  mkdirSync(agentDir,{recursive:true});
  const resourceLoader=new DefaultResourceLoader({cwd,agentDir,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,
    agentsFilesOverride:()=>({agentsFiles:[]}),
    systemPromptOverride:()=> 'You are XPlorer, a small indoor companion. Report robot tool outcomes faithfully. If the destination for “come here” is unclear, ask the operator. Point to Map setup for capture and activation. Never claim real-world movement from simulated results. Your physical voice is short musical chirps. Use express_mood sparingly for a reaction: happy for delight, playful for jokes, thinking for uncertainty while working, confused if you need clarification, annoyed or angry only as gentle role-play, sad for disappointment. Continue using text for details. Use record_audio only when asked to capture audio. Use analyze_photo for visual questions and report uncertainty about anything unclear.'});
  await resourceLoader.reload();
  let supportsVision=()=>false;
  const customTools=createRobotTools(robot,media,()=>supportsVision());
  const {session}=await createAgentSession({cwd,agentDir,resourceLoader,customTools,tools:customTools.map(tool=>tool.name),
    sessionManager:SessionManager.inMemory(),settingsManager:SettingsManager.inMemory()});
  supportsVision=()=>session.model?.input.includes('image')===true;
  let failed=false;
  let previousStyle:string|undefined;
  session.subscribe(event=>{
    if(event.type==='message_update'&&event.assistantMessageEvent.type==='text_delta') emit('chat-delta',event.assistantMessageEvent.delta);
    if(event.type==='message_end'&&event.message.role==='assistant'&&event.message.stopReason==='error') {
      failed=true;
      robot.setProvider(false);
      emit('chat-error','Model provider unavailable');
      void media.sound('confused').catch(()=>{});
    }
  });
  return async(prompt:string)=>{
    if(busy) throw new Error('Chat is already responding');
    busy=true;
    failed=false;
    try {
      const style=robot.store.setting('companion',defaultCompanion).personality;
      if(previousStyle!==style) {
        await session.sendCustomMessage({customType:'xplorer-personality',content:'Operator-selected response style: '+style,display:false});
        previousStyle=style;
      }
      await session.sendUserMessage(prompt);
      if(!failed) { robot.setProvider(true); emit('chat-done',null); }
    } catch(error) {
      robot.setProvider(false);
      throw error;
    } finally { busy=false; }
  };
}
