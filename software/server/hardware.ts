import {get,request as sendRequest} from 'node:http';
import {z} from 'zod';
import {driveSpeeds} from '../drive-speed.ts';

const sample=z.object({voltage:z.number(),current:z.number(),observedAt:z.number()});
const imuSample=z.object({ax:z.number(),ay:z.number(),az:z.number(),yawRate:z.number(),observedAt:z.number()});
const scanSample=z.object({
  ranges:z.array(z.number().min(.03).max(12).nullable()).length(360),
  yaw:z.number().nullable(),observedAt:z.number()
});
export type ScanSample=z.infer<typeof scanSample>;
export type PowerSample=z.infer<typeof sample>;
export type ImuSample=z.infer<typeof imuSample>;
const motorDuty=z.int().min(-driveSpeeds.fast.maxDuty).max(driveSpeeds.fast.maxDuty);
const wheelSample=z.object({
  left:z.int(),right:z.int(),observedAt:z.number(),
  motorDuty:z.tuple([motorDuty,motorDuty]).optional(),
  curveReady:z.boolean().optional(),
  channels:z.tuple([z.int(),z.int(),z.int(),z.int()]).optional(),
  pose:z.object({
    x:z.number(),y:z.number(),yaw:z.number(),track:z.number().positive(),
    calibrated:z.boolean(),segment:z.string(),
    net:z.tuple([z.int(),z.int()]).optional(),travel:z.tuple([z.int(),z.int()]).optional(),
    distance:z.number().nonnegative().optional()
  }).optional()
});
export type WheelSample=z.infer<typeof wheelSample>;

// Check on both the navigation read and the independent motor refresh timer.
export function navigationFault(wheels:WheelSample|null,scan:ScanSample|null,now=Date.now()){
  if(!wheels?.pose||wheels.observedAt>now||now-wheels.observedAt>250)return 'No fresh wheel odometry';
  if(!wheels.pose.calibrated)return 'Wheel odometry is not calibrated';
  if(!scan||scan.observedAt>now||now-scan.observedAt>300)return 'No fresh LiDAR measurement';
  if(scan.yaw===null)return 'LiDAR-Ausrichtung fehlt';
  return null;
}

// A stopped planner may wait for a new frame. Never apply this to a drive
// request cancelled by the watchdog or to unconfirmed wheel telemetry.
export function stationaryRefresh(wheels:WheelSample|null,scan:ScanSample|null,requestedStop:boolean,outputBusy:boolean,now=Date.now()){
  if(!requestedStop||outputBusy||!wheels?.pose?.calibrated||!wheels.motorDuty?.every(d=>d===0)||!scan||scan.yaw===null)return false;
  return wheels.observedAt<=now&&scan.observedAt<=now&&navigationFault(wheels,scan,now)!==null;
}

const slamMap=z.object({
  session:z.uuid(),
  grid:z.object({
    width:z.int().positive(),height:z.int().positive(),resolution:z.number().positive(),
    origin:z.object({x:z.number(),y:z.number()}),
    cells:z.array(z.int().min(-1).max(100)).max(1_000_000)
  }).refine(grid=>grid.cells.length===grid.width*grid.height),
  pose:z.object({x:z.number(),y:z.number(),heading:z.number()}).nullable()
});

export async function mappingRequest(socketPath:string,path:'/mapping'|'/mapping/start'|'/mapping/stop',session?:string) {
  return new Promise<z.infer<typeof slamMap>|null>((resolve,reject)=>{
    const request=sendRequest({
      socketPath,path,method:session?'POST':'GET',signal:AbortSignal.timeout(1500),
      headers:session?{'Content-Length':session.length}:undefined
    },response=>{
      let text='';
      response.setEncoding('utf8');
      response.on('data',chunk=>{
        text+=chunk;
        if(text.length>4_100_000) request.destroy(new Error('SLAM-Karte ist zu groß.'));
      });
      response.on('error',reject);
      response.on('end',()=>{
        if(response.statusCode===204) return resolve(null);
        if(response.statusCode!==200) return reject(new Error('SLAM ist derzeit nicht bereit.'));
        try {resolve(slamMap.nullable().parse(JSON.parse(text)));}
        catch(error) {reject(error);}
      });
    });
    request.on('error',reject);
    request.end(session);
  });
}

export const legacyDriveLimit=150;
export const limitWheelDuty=(duty:number,limit:number)=>Math.max(-limit,Math.min(limit,duty));

export function writeManualDrive(socketPath:string,left:number,right:number,done:(limited:boolean,accepted:boolean)=>void,curve=false) {
  const body=`${left} ${right}`;
  let limited=false,accepted=false;
  const request=sendRequest({
    socketPath,path:curve?'/curve-drive':'/manual-drive',method:'POST',timeout:90,headers:{'Content-Length':body.length}
  },response=>{
    accepted=response.statusCode===204;
    limited=!curve&&response.statusCode===400&&Math.max(Math.abs(left),Math.abs(right))>legacyDriveLimit;
    response.resume();
  });
  request.on('timeout',()=>request.destroy());
  request.on('error',()=>{});
  request.on('close',()=>done(limited,accepted));
  request.end(body);
}

export function pollHardware(socketPath:string,update:(power:PowerSample|null,imu:ImuSample|null,scan:ScanSample|null,wheels:WheelSample|null,driveReady?:boolean,mappingReady?:boolean)=>void,navigating:()=>boolean=()=>false) {
  let pending=false,last=-Infinity;
  // ESP32 telemetry runs at 10 Hz. During motion sample often enough to
  // catch each report, while retaining the idle 5 Hz rate and one request in flight.
  const timer=setInterval(()=>{
    const now=performance.now();
    if(pending||(!navigating()&&now-last<190)) return;
    pending=true;last=now;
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
            scanSample.safeParse(value?.scan).data??null,wheelSample.safeParse(value?.wheels).data??null,
            value?.driveReady===true,value?.mappingReady===true);
        } catch {update(null,null,null,null);}
      });
    });
    request.on('timeout',()=>request.destroy());
    request.on('error',()=>update(null,null,null,null));
    request.on('close',()=>{pending=false;});
  },50);
  return ()=>clearInterval(timer);
}
