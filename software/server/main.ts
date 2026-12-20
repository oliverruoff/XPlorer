import {createApp} from './app.ts';

const simulated=(process.env.XPLORER_BACKEND??'simulator')==='simulator';
const {app}=await createApp({
  directory:process.env.XPLORER_DATA??'data',
  token:process.env.XPLORER_TOKEN??'',
  openDashboard:process.env.XPLORER_OPEN_DASHBOARD==='1',
  piTerminal:process.env.XPLORER_PI_TERMINAL==='1',
  imuRest:process.env.XPLORER_IMU_REST,
  simulated,
  provider:process.env.XPLORER_CHAT??(simulated?'simulator':'off'),
  camera:process.env.XPLORER_CAMERA==='1',
  secureCookie:process.env.XPLORER_SECURE_COOKIE==='1',
  rosSocket:process.env.XPLORER_ROS_SOCKET,
  voice:process.env.XPLORER_VOICE==='1',
  restartAfterRestore:()=>{
    const forced=setTimeout(()=>process.exit(75),8000);
    forced.unref();
    void app.close().finally(()=>process.exit(75));
  }
});
await app.listen({host:process.env.XPLORER_HOST??'127.0.0.1',port:Number(process.env.XPLORER_PORT??8080)});
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{void app.close();});
