// Compare matching benchmark runs; count commanded stops, not physical standstill.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const read=(dir,key)=>JSON.parse(readFileSync(join(dir,`${key}.json`),'utf8'));
function load(dir){
  return read(dir,'results').map(row=>{
    let stops=0,changes=0,last='0,0';
    for(const frame of read(dir,row.key).trace){
      const command=frame.slice(-2).join(',');
      if(command===last)continue;
      if(command==='0,0')stops++;
      changes++;last=command;
    }
    return {...row,stops,changes};
  }).sort((a,b)=>a.key.localeCompare(b.key));
}
const [before,after]=process.argv.slice(2).map(load);
const ids=rows=>rows.map(({key,timing,from,to})=>[key,timing,from,to]);
assert.deepEqual(ids(before),ids(after),'different benchmark routes');
const paired=before.map((r,i)=>r.ok&&after[i].ok);
function report(rows){
  const sum=(field,matched=false)=>rows.reduce((s,r,i)=>s+(!matched||paired[i]?Number(r[field]):0),0);
  return {ok:sum('ok'),collisions:sum('collision'),requests:sum('requests'),
    minGapCm:Math.min(...rows.flatMap(r=>r.gapCm==null?[]:[r.gapCm])),
    paired:paired.filter(Boolean).length,seconds:+sum('seconds',true).toFixed(2),
    stopCommands:sum('stops',true),changes:sum('changes',true)};
}
console.table({before:report(before),after:report(after)});
for(const [i,r] of after.entries())if(r.collision||!r.stopped||before[i].ok&&!r.ok){
  console.error('Regression or unsafe finish:',r.key,r.error);process.exitCode=1;
}
