import {createServer} from 'vite';
import {simulate,scenarios,rooms,carpets} from '../software/sim/world.ts';
import {mkdir} from 'node:fs/promises';
const cache=new Map();
const server=await createServer({configFile:false,server:{host:'127.0.0.1'},plugins:[{name:'simulation',configureServer(s){
  s.middlewares.use('/simulation',async(req,res,next)=>{
    const url=new URL(req.url,'http://localhost'),name=url.pathname.slice(1);
    if(name!=='home'&&!scenarios.includes(name)&&!carpets.includes(name))return next();
    const marked=!carpets.includes(name)||url.searchParams.get('marked')!=='0';
    const from=Number(url.searchParams.get('from')??2),to=Number(url.searchParams.get('to')??4);
    if(name==='home'&&(!Number.isInteger(from)||!Number.isInteger(to)||!rooms[from]||!rooms[to]||from===to)){
      res.statusCode=400;res.end('Zwei unterschiedliche Räume auswählen');return;
    }
    const key=name==='home'?`${name}:${from}:${to}`:`${name}:${marked}`;
    try{
      if(!cache.has(key))cache.set(key,simulate(name,42,'retry',from,to,marked));
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(await cache.get(key)));
    }catch(error){cache.delete(key);next(error);}
  });
}}]});
await server.listen();const url=server.resolvedUrls.local[0]+'software/sim/replay.html';console.log(url);
if(process.argv.includes('--screenshots')){
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({args:['--enable-unsafe-swiftshader']});
  try{
    await mkdir('dist/replays',{recursive:true});
    const page=await browser.newPage({viewport:{width:1440,height:940}});
    page.on('pageerror',console.error);
    for(const name of ['home','detour','door','closed','rugEntry','rugTurn','rugBypass','rugHome']){
      await page.goto(url+'?case='+name);await page.locator('canvas').waitFor({timeout:60000});
      await page.locator('[data-robot="loaded"]').waitFor({timeout:10000});
      if(name==='home'){
        await page.getByRole('slider').focus();await page.keyboard.press('Home');
      }
      if(name==='detour'){
        const slider=page.getByRole('slider');
        await slider.evaluate(el=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,Math.floor(Number(el.max)*.63));el.dispatchEvent(new Event('input',{bubbles:true}));});
        await page.getByText('Fahrt läuft',{exact:true}).waitFor({timeout:3000});
        await page.getByText('Folgen',{exact:true}).click();await page.waitForTimeout(300);
        await page.screenshot({path:'dist/replays/follow.png'});
      }
      await page.getByText('Übersicht',{exact:true}).click();await page.waitForTimeout(500);
      await page.screenshot({path:`dist/replays/${name}.png`});
    }
  }finally{await browser.close();await server.close();}
}
