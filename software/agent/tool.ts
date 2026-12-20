import type {ToolDefinition} from '@earendil-works/pi-coding-agent';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {schemas,type ToolName} from '../server/schema.ts';
import type {Robot} from '../server/robot.ts';

export function robotTool(name:ToolName,description:string) {
  return (robot:Robot) => ({
    name:name.replaceAll('-','_'),label:name,description,
    parameters:z.toJSONSchema(schemas[name]) as ToolDefinition['parameters'],
    async execute(_id,args,signal) {
      let result:unknown;
      try {
        signal?.throwIfAborted();
        await robot.prepareLidar?.(name,signal);
        signal?.throwIfAborted();
        result=await robot.command(name,args,signal);
        if(result && typeof result==='object' && 'id' in result && 'status' in result && result.status==='running') {
          const job=robot.jobs.get(String(result.id))!;
          const pending=()=>job.status==='running'||job.status==='paused';
          const cancel=()=>{ if(robot.job?.id===job.id&&pending()) robot.stop('Chat cancelled'); };
          signal?.addEventListener('abort',cancel,{once:true});
          try {
            if(signal?.aborted) cancel();
            while(pending()) await delay(50);
            result=job;
          } finally { signal?.removeEventListener('abort',cancel); }
        }
      } catch(error) {
        result={status:'blocked',detail:error instanceof Error?error.message:String(error)};
      }
      return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
    }
  } satisfies ToolDefinition);
}
