import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

const lidar='/dev/serial/by-id/usb-Silicon_Labs_CP2102_USB_to_UART_Bridge_Controller_0001-if00-port0';
const hub='/sys/bus/usb/devices/1-1.3';

export const hubConnected=()=>existsSync(`${hub}/idVendor`);

export function authorizeHub(on:boolean) {
  if(!on&&!hubConnected())return;
  if(readFileSync(`${hub}/idVendor`,'utf8').trim()!=='0bda'||
     readFileSync(`${hub}/idProduct`,'utf8').trim()!=='5411'){
    throw Error('Am USB-Port 1-1.3 wurde nicht der erwartete Hub erkannt.');
  }
  writeFileSync(`${hub}/authorized`,on?'1':'0');
}

export function switchRelay(on:boolean) {
  execFileSync('/usr/bin/pinctrl',['set','17','op',on?'dh':'dl'],{timeout:1000});
}

export async function waitForHub(ready:()=>boolean,timeout:number,signal:AbortSignal) {
  const end=performance.now()+timeout;
  while(!ready()){
    if(performance.now()>=end)throw Error('USB-Hub oder LiDAR meldet sich nicht zurück.');
    await delay(150,undefined,{signal});
  }
}

export const lidarConnected=()=>existsSync(lidar);
