import type {ExtensionAPI,ToolDefinition} from '@earendil-works/pi-coding-agent';
import {robotIdentity} from './chat.ts';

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
  pi.on('session_start',()=>{
    pi.setActiveTools(tools.map(tool=>tool.name));
  });
  pi.on('before_agent_start',event=>{
    event.systemPromptOptions.appendSystemPrompt=robotIdentity;
  });
}
