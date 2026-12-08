import {get} from 'node:http';
import {z} from 'zod';

const sample=z.object({voltage:z.number(),current:z.number(),observedAt:z.number()});
const imuSample=z.object({ax:z.number(),ay:z.number(),az:z.number(),yawRate:z.number(),observedAt:z.number()});
const scanSample=z.object({
  ranges:z.array(z.number().min(.03).max(12).nullable()).length(360),
  yaw:z.number().nullable(),observedAt:z.number()
});
export type ScanSample=z.infer<typeof scanSample>;
export type PowerSample=z.infer<typeof sample>;
export type ImuSample=z.infer<typeof imuSample>;
const wheelSample=z.object({left:z.int(),right:z.int(),observedAt:z.number()});
export type WheelSample=z.infer<typeof wheelSample>;

export function pollHardware(socketPath:string,update:(power:PowerSample|null,imu:ImuSample|null,scan:ScanSample|null,wheels:WheelSample|null)=>void) {
  let pending=false;
  const timer=setInterval(()=>{
    if(pending) return;
    pending=true;
    const request=get({socketPath,path:'/state',timeout:450},response=>{
      let text='';
      response.setEncoding('utf8');
      response.on('data',(chunk:string)=>{
        text+=chunk;
        if(text.length>8192) request.destroy();
      });
      response.on('end',()=>{
        try {
          if(response.statusCode!==200) {update(null,null,null,null);return;}
          const value=JSON.parse(text);
          update(sample.safeParse(value).data??null,imuSample.safeParse(value?.imu).data??null,
            scanSample.safeParse(value?.scan).data??null,wheelSample.safeParse(value?.wheels).data??null);
        } catch {update(null,null,null,null);}
      });
    });
    request.on('timeout',()=>request.destroy());
    request.on('error',()=>update(null,null,null,null));
    request.on('close',()=>{pending=false;});
  },200);
  return ()=>clearInterval(timer);
}
