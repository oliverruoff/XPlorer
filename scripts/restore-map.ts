import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {annotation,name} from '../software/server/schema.ts';
import {Store} from '../software/server/store.ts';

const [file,directory]=process.argv.slice(2);
if(!file||!directory) throw new Error('Usage: node scripts/restore-map.ts BACKUP.json DATA_DIRECTORY');

const backup=z.object({
  id:z.uuid(),
  floor:name,
  grid:z.object({
    width:z.number().int().positive(),
    height:z.number().int().positive(),
    resolution:z.number().positive(),
    origin:z.object({x:z.number(),y:z.number()}),
    cells:z.array(z.number().int().min(-1).max(100)),
  }).refine(grid=>grid.cells.length===grid.width*grid.height,'Grid dimensions do not match its cells'),
  annotations:z.array(annotation),
}).parse(JSON.parse(readFileSync(file,'utf8')));

const store=new Store(directory);
try {
  const latest=store.mapLibrary().find(({map})=>map.floor===backup.floor)?.map;
  if(latest&&isDeepStrictEqual(latest.grid,backup.grid)&&isDeepStrictEqual(latest.annotations,backup.annotations)) {
    console.log(`Already present: ${latest.floor} (${latest.id})`);
  } else {
    store.createFloor(backup.floor);
    const restored=store.saveDraft(backup.floor,backup.grid,backup.annotations);
    console.log(`Restored: ${restored.floor} (${restored.id})`);
  }
} finally {
  store.db.close();
}
