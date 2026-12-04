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
  await page.getByRole('button',{name:'Start capture'}).click();
  await page.locator('canvas').waitFor();
  await page.getByRole('button',{name:'Save draft'}).click();
  await page.getByRole('button',{name:'Activate revision'}).click();
  await page.getByRole('button',{name:'Relocalize'}).click();
  await page.getByText('relocalize · completed Simulator pose verified').waitFor();
  const start=robot.pose.x;
  await page.getByRole('button',{name:'Forward'}).hover();
  await page.mouse.down();
  await page.waitForFunction(()=>document.querySelector('header')?.textContent?.includes('Connected'));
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
  await page.getByLabel('Mood',{exact:true}).selectOption('confused');
  const [preview]=await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/api/media/sound/confused')),
    page.getByRole('button',{name:'Preview in browser'}).click()
  ]);
  assert.equal(preview.headers()['content-type'],'audio/wav');
  await page.getByRole('button',{name:'Stage word'}).click();
  await page.getByRole('button',{name:'Test Explorer'}).click();
  await page.getByRole('button',{name:'Confirm'}).click();
  assert.deepEqual(errors,[]);
  console.log('Browser smoke test passed');
} finally {
  await browser?.close();
  await app.close();
  rmSync(directory,{recursive:true,force:true});
}
