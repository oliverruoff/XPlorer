import type {DockStation,Revision} from '../server/schema.ts';

export type LearnedDock={revision:string;station:DockStation};

export function existingDock(map:Revision,name:string) {
  return map.annotations.some(a=>a.kind==='dock'&&a.name.toLowerCase()===name.trim().toLowerCase());
}
