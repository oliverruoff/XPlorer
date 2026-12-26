import {parentPort} from 'node:worker_threads';
import {scanMatcher} from './scan-map.ts';
import type {ScanSample} from './hardware.ts';
import type {Grid,Pose} from './schema.ts';

let matcher:ReturnType<typeof scanMatcher>|null=null;
parentPort!.on('message',({grid,scan,estimate,recovery,nearDock}:{
  grid?:Grid;scan:ScanSample;estimate:Pose;recovery:boolean;nearDock:boolean
})=>{
  if(grid)matcher=scanMatcher(grid,true);
  const global=recovery?matcher?.(scan):null;
  const local=!estimate||global&&!nearDock?null:matcher?.(scan,estimate);
  if(nearDock&&global&&local&&local.score>=.80&&local.score>=global.score-.02&&
    Math.hypot(global.pose.x-estimate.x,global.pose.y-estimate.y)>.6&&
    Math.hypot(local.pose.x-estimate.x,local.pose.y-estimate.y)<.12&&
    Math.cos(local.pose.heading-estimate.heading)>Math.cos(.15)){
    parentPort!.postMessage({hit:local,global:false});
    return;
  }
  parentPort!.postMessage({hit:global??local,global:!!global});
});
