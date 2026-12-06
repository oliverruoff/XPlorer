import {get} from 'node:http';
import {z} from 'zod';

const sample=z.object({voltage:z.number(),current:z.number(),observedAt:z.number()});
const imuSample=z.object({ax:z.number(),ay:z.number(),az:z.number(),yawRate:z.number(),observedAt:z.number()});
export type PowerSample=z.infer<typeof sample>;
export type ImuSample=z.infer<typeof imuSample>;

export function pollHardware(socketPath:string,update:(power:PowerSample|null,imu:ImuSample|null)=>void) {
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
          if(response.statusCode!==200) {update(null,null);return;}
          const value=JSON.parse(text);
          update(sample.safeParse(value).data??null,imuSample.safeParse(value?.imu).data??null);
        } catch {update(null,null);}
      });
    });
    request.on('timeout',()=>request.destroy());
    request.on('error',()=>update(null,null));
    request.on('close',()=>{pending=false;});
  },200);
  return ()=>clearInterval(timer);
}
