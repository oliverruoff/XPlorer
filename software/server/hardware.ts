import {get} from 'node:http';
import {z} from 'zod';

const sample=z.object({voltage:z.number(),current:z.number(),observedAt:z.number()});
export type PowerSample=z.infer<typeof sample>;

export function pollPower(socketPath:string,update:(value:PowerSample|null)=>void) {
  let pending=false;
  const timer=setInterval(()=>{
    if(pending) return;
    pending=true;
    const request=get({socketPath,path:'/state',timeout:450},response=>{
      let text='';
      response.setEncoding('utf8');
      response.on('data',(chunk:string)=>{
        text+=chunk;
        if(text.length>4096) request.destroy();
      });
      response.on('end',()=>{
        try {
          const result=sample.safeParse(JSON.parse(text));
          update(response.statusCode===200&&result.success?result.data:null);
        } catch {update(null);}
      });
    });
    request.on('timeout',()=>request.destroy());
    request.on('error',()=>update(null));
    request.on('close',()=>{pending=false;});
  },500);
  return ()=>clearInterval(timer);
}
