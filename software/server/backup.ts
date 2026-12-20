import {createHash,randomUUID} from 'node:crypto';
import {copyFileSync,createReadStream,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,lstatSync,writeFileSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
import {z} from 'zod';
import type {Store} from './store.ts';

export const backupContentType='application/x-xplorer-backup';
const magic=Buffer.from('XPLORER-BACKUP-1\n');
const maxBytes=1024**3;
const maxManifest=2*1024**2;
const blockSize=64*1024;
const directories=['maps','memory','chat'];
const rootFiles=['robot.sqlite','skills.json','openai-transcription.json'];
const generations='.backup-restores';
const pointer='.backup-active';
const entry=z.object({path:z.string().min(1).max(2048),bytes:z.int().min(0).max(maxBytes)});
const manifestSchema=z.object({files:z.array(entry).min(1).max(20_000)});
type Entry=z.infer<typeof entry>;

function validPath(path:string) {
  const [root,...parts]=path.split('/');
  return rootFiles.includes(path)||directories.includes(root)&&parts.length>0&&
    parts.every(part=>part!=='.'&&part!=='..'&&part.length>0&&!/[\x00-\x1f\\:]/.test(part));
}

export function activeDataDirectory(base:string) {
  const target=join(base,pointer);
  if(!existsSync(target))return base;
  const id=z.uuid().parse(readFileSync(target,'utf8').trim());
  const directory=join(base,generations,id);
  if(!existsSync(join(directory,'robot.sqlite')))throw Error('Das aktive Roboter-Datenverzeichnis fehlt.');
  return directory;
}

function dataEntries(directory:string,relative:string):Entry[] {
  const path=join(directory,relative);
  if(!existsSync(path))return [];
  const stat=lstatSync(path);
  if(stat.isDirectory())return readdirSync(path).sort().flatMap(name=>dataEntries(directory,relative+'/'+name));
  if(!stat.isFile()||!validPath(relative))throw Error(`Nicht unterstützter Backup-Pfad: ${relative}`);
  return [{path:relative,bytes:stat.size}];
}

export function exportRobotBackup(store:Store) {
  const snapshot=mkdtempSync(join(store.directory,'.backup-export-'));
  const database=join(snapshot,'robot.sqlite');
  try {
    // VACUUM INTO includes committed WAL data in a standalone database.
    store.db.prepare('VACUUM INTO ?').run(database);
    const files=[{path:'robot.sqlite',bytes:lstatSync(database).size},
      ...[...directories,...rootFiles.slice(1)].flatMap(path=>dataEntries(store.directory,path))];
    const manifest=Buffer.from(JSON.stringify(manifestSchema.parse({files})));
    const bytes=magic.length+4+manifest.length+files.reduce((sum,file)=>sum+file.bytes+32,0);
    if(bytes>maxBytes||manifest.length>maxManifest)throw Error('Das Backup überschreitet die Größenlimits.');
    // Capture sidecar files in the same event-loop turn as the database.
    for(const file of files.slice(1)){
      const target=join(snapshot,file.path);
      mkdirSync(dirname(target),{recursive:true,mode:0o700});
      copyFileSync(join(store.directory,file.path),target);
      if(lstatSync(target).size!==file.bytes)throw Error('Eine Backup-Datei wurde gleichzeitig geändert. Bitte versuche es erneut.');
    }
    const size=Buffer.alloc(4);
    size.writeUInt32BE(manifest.length);
    const stream=Readable.from((async function*(){
      yield magic;
      yield size;
      yield manifest;
      for(const file of files){
        const hash=createHash('sha256');
        for await(const chunk of createReadStream(join(snapshot,file.path))){
          hash.update(chunk);
          yield chunk;
        }
        yield hash.digest();
      }
    })());
    stream.once('close',()=>rmSync(snapshot,{recursive:true,force:true}));
    return {stream,bytes};
  } catch(error) {
    rmSync(snapshot,{recursive:true,force:true});
    throw error;
  }
}

export async function stageRobotBackup(base:string,source:Readable) {
  base=resolve(base);
  const id=randomUUID();
  const directory=join(base,generations,id);
  mkdirSync(directory,{recursive:true,mode:0o700});
  try {
    const iterator=source[Symbol.asyncIterator]();
    let pending=Buffer.alloc(0);
    let received=0;
    const next=async()=>{
      const {value,done}=await iterator.next();
      if(done)return null;
      const chunk=Buffer.from(value);
      received+=chunk.length;
      if(received>maxBytes)throw Error('Das Backup überschreitet das Limit von 1 GiB.');
      return chunk;
    };
    const read=async(bytes:number)=>{
      const result=Buffer.alloc(bytes);
      let offset=0;
      while(offset<bytes){
        if(!pending.length){
          const chunk=await next();
          if(!chunk)throw Error('Die Backup-Datei ist unvollständig.');
          pending=chunk;
        }
        const length=Math.min(bytes-offset,pending.length);
        pending.copy(result,offset,0,length);
        pending=pending.subarray(length);
        offset+=length;
      }
      return result;
    };
    if(!(await read(magic.length)).equals(magic))throw Error('Diese Datei ist kein unterstütztes XPlorer-Backup.');
    const length=(await read(4)).readUInt32BE();
    if(length>maxManifest)throw Error('Das Dateiverzeichnis im Backup ist zu groß.');
    const {files}=manifestSchema.parse(JSON.parse((await read(length)).toString()));
    if(files.reduce((sum,file)=>sum+file.bytes+32,received-pending.length)>maxBytes)throw Error('Das Backup überschreitet das Limit von 1 GiB.');
    const names=new Set(files.map(file=>file.path));
    if(names.size!==files.length||!names.has('robot.sqlite')||files.some(file=>!validPath(file.path))){
      throw Error('Das Backup enthält ungültige Dateipfade.');
    }
    for(const file of files){
      const path=join(directory,file.path);
      mkdirSync(dirname(path),{recursive:true,mode:0o700});
      const output=await open(path,'wx',0o600);
      const hash=createHash('sha256');
      try {
        let remaining=file.bytes;
        while(remaining>0){
          const chunk=await read(Math.min(blockSize,remaining));
          hash.update(chunk);
          await output.writeFile(chunk);
          remaining-=chunk.length;
        }
        await output.sync();
      } finally {await output.close();}
      if(!hash.digest().equals(await read(32)))throw Error(`Beschädigte Datei im Backup: ${file.path}`);
    }
    if(pending.length||await next())throw Error('Das Backup enthält unerwartete zusätzliche Daten.');
    const db=new DatabaseSync(join(directory,'robot.sqlite'),{readOnly:true});
    try {
      if(db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok')throw Error('Die Datenbank im Backup ist beschädigt.');
      db.prepare('SELECT name,value FROM setting LIMIT 1').get();
      for(const {id} of db.prepare('SELECT id FROM revision').all()){
        if(typeof id!=='string'||!z.uuid().safeParse(id).success||!names.has(`maps/${id}.json`)){
          throw Error('Im Backup fehlen Kartendaten.');
        }
      }
    } finally {db.close();}
    for(const file of rootFiles.slice(1)){
      if(names.has(file))JSON.parse(readFileSync(join(directory,file),'utf8'));
    }
    return {
      discard:()=>rmSync(directory,{recursive:true,force:true}),
      activate:()=>{
        const file=join(base,`${pointer}-${id}`);
        writeFileSync(file,id,{mode:0o600,flag:'wx',flush:true});
        renameSync(file,join(base,pointer));
      }
    };
  } catch(error) {
    rmSync(directory,{recursive:true,force:true});
    throw error;
  }
}
