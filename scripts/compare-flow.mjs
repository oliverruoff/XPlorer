// Compare matching benchmark runs; count commanded stops, not physical standstill.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const read=(dir,key)=>JSON.parse(readFileSync(join(dir,`${key}.json`),'utf8'));
function load(dir){
  return read(dir,'results').map(row=>{
    let stops=0,changes=0,pivots=0,arcs=0,last='0,0',pivot=false,arc=false;
    for(const frame of read(dir,row.key).trace){
      const command=frame.slice(-2).join(',');
      if(command===last)continue;
      const [l,r]=frame.slice(-2);
      if(!pivot&&l*r<0)pivots++;
      if(!arc&&l>0&&r>0&&l!==r)arcs++;
      pivot=l*r<0;arc=l>0&&r>0&&l!==r;
      if(command==='0,0')stops++;
      changes++;last=command;
    }
    return {...row,stops,changes,pivots,arcs};
  }).sort((a,b)=>a.key.localeCompare(b.key));
}
const [before,after]=process.argv.slice(2).map(load);
const ids=rows=>rows.map(({key,timing,motor,point,from,to})=>[key,timing,motor,point,from,to]);
assert.deepEqual(ids(before),ids(after),'different benchmark routes');
const paired=before.map((r,i)=>r.ok&&after[i].ok);
function report(rows){
  const sum=(field,matched=false)=>rows.reduce((s,r,i)=>s+(!matched||paired[i]?Number(r[field]):0),0);
  const dynamics=rows[0]?.motor?{
    heldSeconds:+(sum('heldMs',true)/1000).toFixed(2),
    accelCost:+sum('accelerationCost',true).toFixed(2),
    peak:+Math.max(...rows.filter((_,i)=>paired[i]).map(r=>r.peakAcceleration)).toFixed(2)
  }:{};
  return {...dynamics,ok:sum('ok'),collisions:sum('collision'),requests:sum('requests'),
    minGapCm:Math.min(...rows.flatMap(r=>r.gapCm==null?[]:[r.gapCm])),
    paired:paired.filter(Boolean).length,seconds:+sum('seconds',true).toFixed(2),
    stopCommands:sum('stops',true),changes:sum('changes',true),
    pivots:sum('pivots',true),arcs:sum('arcs',true)};
}
console.table({before:report(before),after:report(after)});
for(const [i,r] of after.entries())if(r.collision||!r.stopped||before[i].ok&&!r.ok){
  console.error('Regression or unsafe finish:',r.key,r.error);process.exitCode=1;
}
