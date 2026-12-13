// Render only recorded runs. No synthetic scores or hand-drawn paths.
import {chromium} from 'playwright';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
const dir=resolve(process.argv[2]??'dist/benchmarks');
const read=name=>JSON.parse(readFileSync(resolve(dir,name+'.json'),'utf8'));
const cases=['before','rooms','bridge','points','stress'];
const runs=Object.fromEntries(cases.map(name=>[name,read(name+'/results')]));
const grid=JSON.parse(readFileSync('backups/maps/Erdgeschoss_v1.json','utf8')).grid;
const out=resolve(dir,'report');mkdirSync(out,{recursive:true});
const rows=cases.flatMap(profile=>runs[profile].map(r=>({profile,...r,pointX:r.point?.x,pointY:r.point?.y})));
const columns='profile key seed from to pointX pointY ok seconds cm degrees gapCm collision stopped replans requests error'.split(' ');
writeFileSync(resolve(out,'navigation.csv'),[columns.join(','),...rows.map(r=>columns.map(k=>'"'+String(r[k]??'').replaceAll('"','""')+'"').join(','))].join('\n')+'\n');
const seed=runs.before[0].seed;
const paired=runs.before.map(b=>[b,runs.rooms.find(a=>a.key===b.key)]);
if(paired.length!==56||paired.some(([b,a])=>!a||a.from!==b.from||a.to!==b.to))throw new Error('Need matching 56 room pairs');
const common=paired.filter(([b,a])=>b.ok&&a.ok);
const sum=a=>a.reduce((s,n)=>s+n,0);
const counts=a=>({n:a.length,ok:a.filter(r=>r.ok).length,collisions:a.filter(r=>r.collision).length,requests:sum(a.map(r=>r.requests))});
const seconds=i=>sum(common.map(pair=>pair[i].seconds));
const summary={before:counts(runs.before),after:counts(paired.map(pair=>pair[1])),paired:common.length,faster:common.filter(([b,a])=>a.seconds<b.seconds).length,
  beforeSeconds:seconds(0),afterSeconds:seconds(1),saving:100*(1-seconds(1)/seconds(0)),all:counts(rows.filter(r=>r.profile!=='before')),
  profiles:Object.fromEntries(cases.map(k=>[k,counts(runs[k])]))};
console.log(summary);writeFileSync(resolve(out,'summary.json'),JSON.stringify(summary,null,2));
const browser=await chromium.launch();
try{
  const page=await browser.newPage({viewport:{width:1480,height:960}});
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;background:#0a1322;color:#edf5ff;font:22px system-ui}main{padding:42px 52px;width:1480px}
    header,footer,.row{display:flex;justify-content:space-between;align-items:center;gap:14px}header{font-weight:600;letter-spacing:3px;color:#67e1de;font-size:17px}
    footer{font-size:18px;color:#a6bad2;margin-top:25px}h1{font-size:42px;letter-spacing:-1px;margin:18px 0 6px}p{margin:0 0 26px;color:#a9c1db}b{color:#7aebd0}
    .card{padding:20px 24px;border:1px solid #2e4461;background:#111f34;border-radius:20px;flex:1;align-self:stretch}.card strong{display:block;font-size:38px;line-height:1.35}small{color:#b4cbe0;font-size:18px}
    table{width:100%;margin-top:24px;table-layout:fixed;border-spacing:5px;font-variant-numeric:tabular-nums}th{font-size:17px;color:#b5cbe6;font-weight:600}th:first-child{text-align:left;width:170px}
    td{padding:10px 0;border-radius:8px;background:#1a3352;text-align:center}td.new{background:#10403f;color:#89eed4}td.fail{background:#4f2c37;color:#ffad9d}td.same{color:#617994;background:#101d31}
    .dot{display:inline-block;width:16px;height:16px;margin-right:8px;border-radius:4px}canvas{display:block;width:100%;margin:12px 0}.orange{color:#ffb291}.teal{color:#74ead1}
  </style><main></main>`);
  const snap=async name=>page.locator('main').screenshot({path:resolve(out,name+'.png')});
  await page.evaluate(({paired,summary,seed})=>{
    const names=[...new Set(paired.map(([,a])=>a.from))];
    const num=x=>x.toFixed(1).replace('.',',');
    document.querySelector('main').innerHTML=`<header>XPLORER · NAVIGATION LAB<span>ERDGESCHOSS_V1 &nbsp; / &nbsp; SIMULATION</span></header>
      <h1>Alle Wege zwischen den acht Räumen</h1><p>Start links, Ziel oben. Jede Zahl ist die gemessene Fahrzeit in Simulationssekunden.</p>
      <div class="row"><div class="card"><small>Ziel erreicht · vorher → jetzt</small><strong>${summary.before.ok} / 56 → <b>${summary.after.ok} / 56</b></strong></div>
      <div class="card"><small>Kollisionen im Modell · vorher → jetzt</small><strong>${summary.before.collisions} → <b>${summary.after.collisions}</b></strong></div>
      <div class="card"><small>Gesamtfahrzeit · ${summary.paired} vergleichbare Fahrten</small><strong><b>${num(summary.saving)} % weniger</b></strong></div></div>
      <table><thead><tr><th>START ↓ &nbsp; ZIEL →</th>${names.map(n=>`<th>${n}</th>`).join('')}</tr></thead><tbody>${names.map(s=>`<tr><th>${s}</th>${names.map(t=>{
        if(t===s)return '<td class="same">–</td>';
        const [b,a]=paired.find(([r])=>r.from===s&&r.to===t);
        return `<td class="${a.ok?(b.ok?'':'new'):'fail'}">${a.ok?num(a.seconds):'Stopp'}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table>
      <footer><span><i class="dot" style="background:#19736b"></i>Neu geschafft &nbsp; &nbsp; <i class="dot" style="background:#355d8c"></i>Beide Versionen erfolgreich</span><span>Seed ${seed} · direktes Feedback · keine Hardware</span></footer>`;
  },{paired,summary,seed});await snap('01-matrix');
  const key=`${seed}-01`;
  await page.evaluate(({grid,before,after,common,summary})=>{
    const num=x=>x.toFixed(1).replace('.',',');
    document.querySelector('main').innerHTML=`<header>XPLORER · NAVIGATION LAB<span>AUFGEZEICHNETE FAHRTEN &nbsp; / &nbsp; SIMULATION</span></header>
      <h1>${after.result.from} → ${after.result.to} · durch die enge Tür</h1><p>Die Linien zeigen die tatsächlich simulierte Bewegung, nicht die geplante Route.</p>
      <div class="row">${[before,after].map((run,i)=>`<div class="card"><div class="row"><strong class="${i?'teal':'orange'}">${i?'Jetzt':'Vorher'}</strong><span>${run.result.ok?'Ziel erreicht':'Abgebrochen'} · ${num(run.result.seconds)} s</span></div><canvas width="720" height="500"></canvas><small>Restabstand zum Ziel: ${num(run.result.cm)} cm · Agentenanfragen: ${run.result.requests}</small></div>`).join('')}</div>
      <footer><span>Weiß: Wände und Hindernisse · Rot: gesperrte Treppe</span><span>Erdgeschoss_v1 · Seed ${after.result.seed}</span></footer>
      <div class="card" style="margin-top:22px">${summary.faster} von ${common.length} gemeinsam erfolgreichen Strecken waren schneller. <b>${num(summary.beforeSeconds)} s → ${num(summary.afterSeconds)} s</b> insgesamt.</div>`;
    const traces=[before.trace,after.trace],all=traces.flat();
    const x0=Math.min(...all.map(s=>s[1])),x1=Math.max(...all.map(s=>s[1])),y0=Math.min(...all.map(s=>s[2])),y1=Math.max(...all.map(s=>s[2]));
    const scale=Math.min(720/(x1-x0+1.6),500/(y1-y0+1.4));
    const X=x=>360+scale*(x-(x0+x1)/2),Y=y=>250-scale*(y-(y0+y1)/2);
    document.querySelectorAll('canvas').forEach((canvas,i)=>{
      const c=canvas.getContext('2d');const {width,resolution:r,cells,origin}=grid;
      c.fillStyle='#0b1628';c.fillRect(0,0,720,500);
      cells.forEach((v,n)=>{if(v<0)return;const x=X(origin.x+(n%width)*r),y=Y(origin.y+(Math.floor(n/width)+1)*r);if(x>720||y>500||x< -12||y< -12)return;
        c.fillStyle=v===0?'#233852':'#b8d5ef';c.fillRect(Math.floor(x),Math.floor(y),Math.ceil(x+scale*r)-Math.floor(x),Math.ceil(y+scale*r)-Math.floor(y));});
      for(const zone of grid.zones){c.fillStyle='#ea755f';c.beginPath();for(const p of zone)c.lineTo(X(p.x),Y(p.y));c.closePath();c.fill();}
      c.lineCap=c.lineJoin='round';c.beginPath();for(const [,x,y] of traces[i])c.lineTo(X(x),Y(y));
      c.strokeStyle='#061321';c.lineWidth=15;c.stroke();c.strokeStyle=i?'#44f1c8':'#ff966b';c.lineWidth=9;c.stroke();
      const mark=(p,title,color,shift)=>{const x=X(p[1]),y=Y(p[2]);c.fillStyle=color;c.beginPath();c.arc(x,y,10,0,Math.PI*2);c.fill();c.strokeStyle='#071426';c.lineWidth=3;c.stroke();
        c.font='bold 24px system-ui';c.textAlign=shift>0?'left':'right';c.lineWidth=7;c.strokeText(title,x+shift,y+8);c.fillText(title,x+shift,y+8);};
      mark(after.trace[0],'Start','#f5fbff',-18);mark(after.trace.at(-1),'Ziel','#75ffda',18);
      if(!i)mark(before.trace.at(-1),'Stopp','#ffb18e',22);
    });
  },{grid:{...grid,zones:JSON.parse(readFileSync('backups/maps/Erdgeschoss_v1.json','utf8')).annotations.filter(a=>a.kind==='keep-out').map(a=>a.vertices)},before:read('before/'+key),after:read('rooms/'+key),common,summary});await snap('02-door');
  await page.evaluate(({summary,rows})=>{
    const labels={rooms:'Raumziele · direkte Rückmeldung',bridge:'Raumziele · verzögerte Motoren',points:'Freie Kartenpunkte · verzögerte Motoren',stress:'Mehr Schlupf und fehlende LiDAR-Strahlen'};
    const live=rows.filter(r=>r.profile!=='before');
    const points=new Set(live.filter(r=>r.point).map(r=>r.point.x+':'+r.point.y));
    const median=values=>{values.sort((a,b)=>a-b);return (values[Math.floor(values.length/2)]+values[Math.floor((values.length-1)/2)])/2;};
    document.querySelector('main').innerHTML=`<header>XPLORER · NAVIGATION LAB<span>STRESSTEST &nbsp; / &nbsp; SIMULATION</span></header>
      <h1>${live.length} Fahrten auf Erdgeschoss_v1</h1><p>Mit Motorträgheit, Radschlupf und verrauschten LiDAR-Messungen. Testagent statt echtem KI-Modell.</p>
      <div class="row"><div class="card"><small>Erfolgreich</small><strong><b>${summary.all.ok} / ${live.length}</b></strong></div><div class="card"><small>Ohne Agentenhilfe erfolgreich</small><strong>${live.filter(r=>r.ok&&!r.requests).length}</strong></div><div class="card"><small>Kollisionen im Modell</small><strong>${summary.all.collisions}</strong></div></div>
      <div style="margin-top:26px">${Object.entries(labels).map(([k,label])=>{const values=live.filter(r=>r.profile===k),ok=values.filter(r=>r.ok);return `<div class="card" style="margin-top:11px"><div class="row"><span>${label}</span><b>${ok.length} / ${values.length} erreicht</b><span>Rückfragen: ${summary.profiles[k].requests}</span><span>${median(ok.map(r=>r.cm)).toFixed(1).replace('.',',')} cm Median</span></div></div>`;}).join('')}</div>
      <p style="margin:20px 0 0;font-size:20px">${points.size} verschiedene Kartenpunkte. Stresstest: 5 % fehlende LiDAR-Strahlen und ungleicher Schlupf der Räder.</p>
      <footer><span>Erfolg: Stopp unter 10 cm Zielabstand, bei Raumzielen zusätzlich unter 12° Richtungsfehler.</span><span>Keine Hardware</span></footer>`;
  },{summary,rows});await snap('03-stress');
}finally{await browser.close();}
