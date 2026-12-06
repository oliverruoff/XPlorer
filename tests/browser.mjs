import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createApp} from '../software/server/app.ts';

const directory=mkdtempSync(join(tmpdir(),'xplorer-browser-'));
const token='browser-fixture-token';
const {app,robot}=await createApp({directory,token,simulated:true,provider:'simulator'});
let browser;
try {
  const url=await app.listen({host:'127.0.0.1',port:0});
  browser=await chromium.launch({executablePath:process.env.XPLORER_TEST_CHROME||undefined});
  const page=await browser.newPage({viewport:{width:1100,height:850}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('LAN access token').fill(token);
  await page.getByRole('button',{name:'Connect',exact:true}).click();
  await page.getByText('Simulator · Connected').waitFor();
  const open=async(name)=>{
    await page.getByLabel('Menu',{exact:true}).click();
    await page.getByRole('navigation',{name:'Dashboard views'}).getByRole('button',{name,exact:true}).click();
  };
  await open('Map');
  await page.getByRole('button',{name:'Start capture'}).click();
  await page.locator('canvas').waitFor();
  await page.getByRole('button',{name:'Save draft'}).click();
  await page.getByRole('button',{name:'Activate revision'}).click();
  await page.getByRole('button',{name:'Relocalize'}).click();
  await open('Drive');
  await page.getByText('relocalize · completed Simulator pose verified').waitFor();
  const start=robot.pose.x;
  await page.getByRole('button',{name:'Forward'}).hover();
  await page.mouse.down();
  await new Promise(resolve=>setTimeout(resolve,240));
  assert.ok(robot.state().lease);
  await page.mouse.up();
  await new Promise(resolve=>setTimeout(resolve,125));
  assert.equal(robot.state().lease,false);
  assert.ok(robot.pose.x>start);
  await page.mouse.down();
  await new Promise(resolve=>setTimeout(resolve,125));
  assert.ok(robot.state().lease);
  await page.reload();
  await page.getByText('Simulator · Connected').waitFor();
  assert.equal(robot.state().lease,false);
  await page.getByLabel('Message',{exact:true}).fill('battery status');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.getByText(/Simulated battery 78%/).waitFor();
  const left=await page.getByRole('region',{name:'Live overview'}).boundingBox();
  const right=await page.getByRole('region',{name:'Chat with XPlorer'}).boundingBox();
  assert.equal(left.y,right.y);
  assert.equal(left.height,right.height);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollHeight),850);
  const cameraPane=await page.getByRole('heading',{name:'Camera',exact:true}).boundingBox();
  const chatPane=await page.getByRole('region',{name:'Chat with XPlorer'}).boundingBox();
  assert.ok(chatPane.x>cameraPane.x);
  const messages=page.getByRole('log');
  await page.getByLabel('Message',{exact:true}).fill('battery status '.repeat(180));
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.messages p').length===4);
  assert.ok(await messages.evaluate(list=>list.scrollHeight>list.clientHeight&&
    Math.abs(list.scrollHeight-list.clientHeight-list.scrollTop)<2));

  await page.route('**/api/chat',route=>route.fulfill({status:409,json:{error:'Manual drive unavailable'}}));
  await page.getByLabel('Message',{exact:true}).fill('fixture error');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.locator('.toast-error').getByText('Manual drive unavailable').waitFor();
  await page.getByRole('button',{name:'Dismiss message'}).click();
  assert.equal(await page.locator('.toast').count(),0);
  await page.setViewportSize({width:390,height:700});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollHeight),700);
  await page.getByRole('navigation',{name:'Overview panels'}).getByRole('button',{name:'Chat'}).click();
  await page.getByLabel('Message',{exact:true}).waitFor();
  await page.setViewportSize({width:1100,height:850});
  await page.getByLabel('Menu',{exact:true}).click();
  await page.getByRole('button',{name:'Sounds',exact:true}).click();
  const [preview]=await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/api/media/sound/confused')),
    page.getByRole('button',{name:'Preview confused'}).click()
  ]);
  assert.equal(preview.headers()['content-type'],'audio/wav');
  await page.getByLabel('Menu',{exact:true}).click();
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  const words=page.getByRole('list',{name:'Wake words'});
  await words.getByText('Explorer',{exact:true}).waitFor();
  await page.getByLabel('New wake word').fill('Hello robot');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  await words.getByText('Hello robot',{exact:true}).waitFor();
  await words.getByRole('button',{name:'Remove Explorer',exact:true}).click();
  await words.getByText('Explorer',{exact:true}).waitFor({state:'detached'});
  await page.getByLabel('Menu',{exact:true}).click();
  await page.getByRole('button',{name:'Sensors',exact:true}).click();
  await page.getByRole('heading',{name:'MPU6050'}).waitFor();
  await page.getByLabel('Menu',{exact:true}).click();
  await page.getByRole('button',{name:'Logs',exact:true}).click();
  await page.getByRole('heading',{name:'Voice logs'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Stop',exact:true}).count(),0);
  assert.deepEqual(errors,[]);
  console.log('Browser smoke test passed');
} finally {
  await browser?.close();
  await app.close();
  rmSync(directory,{recursive:true,force:true});
}
