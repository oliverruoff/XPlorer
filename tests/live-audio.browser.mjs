import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createApp} from '../software/server/app.ts';

const directory=mkdtempSync(join(tmpdir(),'xplorer-audio-'));
const {app}=await createApp({directory,token:'',openDashboard:true,simulated:true,provider:'simulator'});
let browser;
try{
  const url=await app.listen({host:'127.0.0.1',port:0});
  browser=await chromium.launch({executablePath:process.env.XPLORER_TEST_CHROME||undefined});
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  let live;
  await page.routeWebSocket('**/api/live',socket=>{
    live=socket;
    socket.connectToServer().onMessage(raw=>{
      const event=JSON.parse(raw);
      if(event.type==='state')event.data.simulated=false;
      socket.send(JSON.stringify(event));
    });
  });
  const fault='Antwort konnte nicht abgespielt werden. Lautsprecher testen.';
  const send=(type,data)=>live.send(JSON.stringify({type,data}));
  const voice=await (await page.request.get(url+'/api/voice')).json();
  voice.pet.error=fault;
  await page.routeWebSocket('**/api/live-audio',socket=>socket.onMessage(command=>{
    send('voice-state',voice);
    void page.evaluate(value=>{window.lastCommand=value;},command);
  }));
  await page.goto(url);
  const listen=page.getByRole('button',{name:'Roboter live hören'});
  const alert=page.getByRole('alert').filter({hasText:fault});
  await listen.waitFor();
  send('voice-error',fault);
  await alert.waitFor();
  await alert.getByRole('button').click();
  for(const command of ['+listen','-listen']){
    await listen.click();
    await page.waitForFunction(value=>window.lastCommand===value,command);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await alert.count(),0);
  }
}finally{
  await browser?.close();
  await app.close();
  rmSync(directory,{recursive:true,force:true});
}
