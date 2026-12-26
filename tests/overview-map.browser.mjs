import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createApp} from '../software/server/app.ts';

const directory=mkdtempSync(join(tmpdir(),'xplorer-overview-map-'));
const token='browser-fixture-token';
const {app,robot}=await createApp({directory,token,simulated:true,provider:'simulator'});
let browser;
try {
  robot.store.createFloor('Stable map');
  const map=robot.store.saveDraft('Stable map',{width:60,height:60,resolution:.1,origin:{x:-3,y:-3},cells:Array(3600).fill(0)});
  robot.store.activate(map.floor,map.id);
  robot.select(map.floor);
  robot.pose={x:0,y:0,heading:0};
  const url=await app.listen({host:'127.0.0.1',port:0});
  browser=await chromium.launch({executablePath:process.env.XPLORER_TEST_CHROME||undefined});
  const page=await browser.newPage({viewport:{width:1500,height:1100}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  await page.getByLabel('Password').fill(token);
  await page.getByRole('button',{name:'Connect',exact:true}).click();
  await page.getByText('Simulator · Connected').waitFor();
  const canvas=page.locator('.overview-map-viewport canvas');
  await canvas.waitFor();
  const bounds=()=>canvas.evaluate(node=>{
    const b=node.getBoundingClientRect(),v=node.parentElement.getBoundingClientRect();
    return {x:b.x,y:b.y,width:b.width,height:b.height,availableWidth:v.width,availableHeight:v.height,transform:node.style.transform};
  });
  const initial=await bounds();
  assert.ok(Math.abs(initial.width-Math.min(initial.availableWidth,initial.availableHeight))<2,'fit fills available space without an intrinsic pixel-size cap');
  for(const [index,pose] of [null,{x:500,y:-500,heading:2},{x:0,y:0,heading:0}].entries()) {
    robot.pose=pose;
    robot.job={id:'sizing-test',action:'navigate-point',status:'blocked',
      detail:`Measurement ${index}: ${'A long navigation message that must not resize the loaded map. '.repeat(index+1)}`};
    robot.emit('change');
    await page.getByText(new RegExp(`Measurement ${index}:`)).waitFor();
    const current=await bounds();
    assert.deepEqual(current,initial,'measurements and status messages must not change the fitted map bounds');
  }
  await page.getByRole('button',{name:'Karte vergrößern',exact:true}).click();
  const expanded=page.getByRole('dialog',{name:'Vergrößerte Karte'}).locator('canvas');
  await expanded.waitFor();
  const expandedBounds=await expanded.boundingBox();
  assert.ok(expandedBounds.width>initial.width);
  assert.deepEqual(errors,[]);
  console.log('Overview map stays fully fitted and stable through missing/outlying poses and long status messages.');
} finally {
  await browser?.close();
  await app.close();
  rmSync(directory,{recursive:true,force:true});
}
