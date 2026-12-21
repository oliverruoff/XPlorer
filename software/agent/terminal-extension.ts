import type {ExtensionAPI,ToolDefinition} from '@earendil-works/pi-coding-agent';
import {Type} from 'typebox';
import {robotIdentity,robotNameContext} from './chat.ts';
import {terminalRecoveryPrompt,type Incident} from '../server/recovery.ts';
import {recoveryEntry} from './recovery-events.ts';
import type {MessageEndEvent,ToolExecutionStartEvent,ToolExecutionEndEvent} from '@earendil-works/pi-coding-agent';

type ToolMetadata=Pick<ToolDefinition,'name'|'label'|'description'|'parameters'>;

export default async function configureRobot(pi:ExtensionAPI) {
  const key=process.env.XPLORER_PI_BRIDGE_KEY;
  const port=process.env.XPLORER_PI_BRIDGE_PORT;
  if(!key||!port) throw new Error('XPlorer robot connection is unavailable');
  const request=async<T>(path:string,args?:unknown,signal?:AbortSignal):Promise<T>=>{
    const response=await fetch('http://127.0.0.1:'+port+'/internal/pi/tools'+path,{
      method:args===undefined?'GET':'POST',
      headers:{authorization:'Bearer '+key,'content-type':'application/json'},
      body:args===undefined?undefined:JSON.stringify(args),
      signal
    });
    if(!response.ok) throw new Error('XPlorer tool request failed ('+response.status+')');
    return response.json() as Promise<T>;
  };
  const tools=await request<ToolMetadata[]>('',undefined,AbortSignal.timeout(5000));
  for(const tool of tools) pi.registerTool({
    ...tool,
    async execute(_id,args,signal,_update,context) {
      if(tool.name==='analyze_photo'&&!context.model?.input.includes('image')) {
        return {content:[{type:'text',text:'The active model does not accept images.'}],details:null};
      }
      return request<Awaited<ReturnType<ToolDefinition['execute']>>>('/'+tool.name,args,signal);
    }
  });
  pi.registerTool({name:'navigation_recovery',label:'Navigationshilfe',
    description:'Einmalige Antwort auf eine Navigationsstörung: stop, retry oder kurzer geplanter Umweg left/right.',
    parameters:Type.Object({id:Type.String(),choice:Type.Union(['stop','retry','left','right'].map(v=>Type.Literal(v)))}),
    async execute(_id,args,signal){
      const result=await request<{accepted:boolean}>('/recovery',args,signal);
      return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
    }
  });
  let timer:ReturnType<typeof setInterval>|undefined,last='',polling=false;
  let activeIncident:string|undefined,traceQueue=Promise.resolve();
  function record(event:MessageEndEvent|ToolExecutionStartEvent|ToolExecutionEndEvent){
    const id=activeIncident;
    if(!id)return;
    const entry=recoveryEntry(event);
    if(entry)traceQueue=traceQueue.then(async()=>{
      await request('/recovery/trace',{id,entry},AbortSignal.timeout(1500));
    }).catch(()=>{});
  }
  pi.on('message_start',({message})=>{
    if(message.role==='custom'&&message.customType==='navigation-incident')
      activeIncident=(message.details as {id:string}).id;
    else if(message.role==='user')activeIncident=undefined;
  });
  pi.on('message_end',record);
  pi.on('tool_execution_start',record);
  pi.on('tool_execution_end',record);
  pi.on('agent_end',()=>{activeIncident=undefined;});
  pi.on('session_start',()=>{
    pi.setActiveTools([...tools.map(tool=>tool.name),'navigation_recovery']);
    clearInterval(timer);
    timer=setInterval(async()=>{
      if(polling)return;
      polling=true;
      try{
        const incident=await request<(Incident&{id:string})|{id?:undefined}>('/recovery',undefined,AbortSignal.timeout(1500));
        if(!incident.id||last===incident.id)return;
        pi.sendMessage({customType:'navigation-incident',display:true,details:incident,
          content:terminalRecoveryPrompt(incident)},
          {triggerTurn:true,deliverAs:'followUp'});
        last=incident.id;
      }catch{/* The controller times out closed if the bridge disappears. */}finally{polling=false;}
    },1000);
  });
  pi.on('session_shutdown',()=>{clearInterval(timer);});
  pi.on('before_agent_start',async event=>{
    event.systemPromptOptions.appendSystemPrompt=robotIdentity;
    const identity=await request<{name:string}>('/identity',undefined,AbortSignal.timeout(1500)).catch(()=>undefined);
    if(identity)event.systemPromptOptions.appendSystemPrompt+='\n\n'+robotNameContext(identity.name);
    if(event.messageType==='custom'&&event.message.customType==='navigation-incident')
      activeIncident=(event.message.details as {id:string}).id;
  });
}
