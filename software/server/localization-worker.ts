import {parentPort} from 'node:worker_threads';
import {scanMatcher} from './scan-map.ts';
import type {ScanSample} from './hardware.ts';
import type {Grid,Pose} from './schema.ts';

let matcher:ReturnType<typeof scanMatcher>|null=null;
parentPort!.on('message',({grid,scan,estimate,recovery}:{
  grid?:Grid;scan:ScanSample;estimate:Pose;recovery:boolean
})=>{
  if(grid)matcher=scanMatcher(grid,true);
  const global=recovery?matcher?.(scan):null;
  const local=global?null:matcher?.(scan,estimate);
  parentPort!.postMessage({hit:global??local,global:!!global});
});
