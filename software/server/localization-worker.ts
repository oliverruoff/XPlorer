import {parentPort} from 'node:worker_threads';
import {scanMatcher} from './scan-map.ts';
import type {ScanSample} from './hardware.ts';
import type {Grid,Pose} from './schema.ts';

let matcher:ReturnType<typeof scanMatcher>|null=null;
parentPort!.on('message',({grid,scan,estimate,recovery}:{
  grid?:Grid;scan:ScanSample;estimate:Pose;recovery:boolean
})=>{
  if(grid)matcher=scanMatcher(grid,true);
  const local=matcher?.(scan,estimate);
  parentPort!.postMessage(local&&local.score>=.72?local:recovery?matcher?.(scan):null);
});
