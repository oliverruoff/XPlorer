import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, readFileSync, writeFileSync, unlinkSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {voltageHistoryWindow} from './battery.ts';
import type {PowerSample} from './hardware.ts';
import type {MotorStep} from './movement.ts';
import type {Gesture} from './gesture.ts';
import type {Annotation, Grid, MapTexture, Revision, Segment} from './schema.ts';

export const defaultMovementNames:Record<Gesture,string|null>={
  nod:'Nicken',shake:'Kopfschütteln','look-left':'Nach links schauen','look-right':'Nach rechts schauen'
};

export class Store {
  readonly db: DatabaseSync;
  readonly directory:string;
  constructor(directory:string) {
    this.directory=directory;
    mkdirSync(join(directory, 'maps'), {recursive:true});
    this.db = new DatabaseSync(join(directory,'robot.sqlite'));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS floor(name TEXT PRIMARY KEY, active TEXT);
      CREATE TABLE IF NOT EXISTS revision(id TEXT PRIMARY KEY, floor TEXT NOT NULL REFERENCES floor(name), annotations TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lidar_draft(id TEXT PRIMARY KEY REFERENCES revision(id) ON DELETE CASCADE, base TEXT NOT NULL, added INTEGER, cleared INTEGER);
      CREATE TABLE IF NOT EXISTS map_texture(
        revision TEXT NOT NULL REFERENCES revision(id) ON DELETE CASCADE, slot TEXT NOT NULL,
        id TEXT NOT NULL, pose TEXT NOT NULL, receivedAt INTEGER NOT NULL, jpeg BLOB NOT NULL,
        PRIMARY KEY(revision,slot)
      );
      CREATE INDEX IF NOT EXISTS map_texture_image ON map_texture(revision,id);
      CREATE TABLE IF NOT EXISTS movement(name TEXT PRIMARY KEY, segments TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS taught_movement(name TEXT PRIMARY KEY COLLATE NOCASE, steps TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS battery_voltage(observedAt INTEGER PRIMARY KEY, voltage REAL NOT NULL, current REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS setting(name TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }
  recordBatteryVoltage({observedAt,voltage,current}:PowerSample) {
    this.db.prepare('INSERT OR IGNORE INTO battery_voltage VALUES (?,?,?)').run(observedAt,voltage,current);
    this.db.prepare('DELETE FROM battery_voltage WHERE observedAt<?').run(observedAt-voltageHistoryWindow);
  }

  batteryVoltageHistory(now=Date.now()) {
    return this.db.prepare('SELECT observedAt, voltage, current FROM battery_voltage WHERE observedAt>=? ORDER BY observedAt')
      .all(now-voltageHistoryWindow) as PowerSample[];
  }

  floors() { return this.db.prepare('SELECT * FROM floor ORDER BY name').all() as {name:string;active:string|null}[]; }
  revisions(floor:string) { return this.db.prepare(`SELECT r.id, r.created, d.added, d.cleared, json_extract(s.value,'$.status') AS review FROM revision r LEFT JOIN lidar_draft d ON d.id=r.id LEFT JOIN setting s ON s.name='review:'||r.id WHERE r.floor=? ORDER BY r.created DESC, r.rowid DESC`).all(floor); }
  pendingDraft(base:string){
    const row=this.db.prepare(`SELECT d.id FROM lidar_draft d LEFT JOIN setting s ON s.name='review:'||d.id WHERE d.base=? AND (s.value IS NULL OR json_extract(s.value,'$.status')='Zweitprüfung') LIMIT 1`).get(base);
    return row?.id as string|undefined;
  }
  deleteRevision(floor:string,id:string){
    const row=this.floors().find(f=>f.name===floor);
    if(!row||row.active===id||this.revisions(floor).length<=1||this.revision(id).floor!==floor)throw Error('Aktive, letzte oder fremde Version kann nicht gelöscht werden.');
    this.db.prepare('DELETE FROM revision WHERE id=? AND floor=?').run(id,floor);
    this.db.prepare('DELETE FROM setting WHERE name IN (?,?)').run('review:'+id,'learned:'+id);
    unlinkSync(join(this.directory,'maps',id+'.json'));
  }
  deleteMap(floor:string){
    const revisions=this.revisions(floor) as {id:string}[];
    if(!revisions.length)throw Error('Karte nicht gefunden.');
    this.db.exec('BEGIN');
    try {
      const deleteSettings=this.db.prepare('DELETE FROM setting WHERE name IN (?,?)');
      for(const {id} of revisions)deleteSettings.run('review:'+id,'learned:'+id);
      this.db.prepare('DELETE FROM revision WHERE floor=?').run(floor);
      this.db.prepare('DELETE FROM floor WHERE name=?').run(floor);
      this.db.prepare("DELETE FROM setting WHERE name='selectedFloor' AND value=?").run(JSON.stringify(floor));
      this.db.exec('COMMIT');
    } catch(error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    for(const {id} of revisions){
      try { rmSync(join(this.directory,'maps',id+'.json'),{force:true}); }
      catch(error) { console.warn('Kartendatei konnte nicht entfernt werden:',id,error); }
    }
    return new Set(revisions.map(({id})=>id));
  }
  lidarDraft(id:string,added:number[],cleared:number[]){
    if(!this.floors().some(f=>f.active===id)||this.pendingDraft(id))return;
    // Do not repeatedly submit rejected or manually rolled-back observations.
    const previous=this.db.prepare(`SELECT s.value FROM lidar_draft d JOIN setting s ON s.name='review:'||d.id WHERE d.base=? LIMIT 8`).all(id);
    if(previous.length>=8)return;
    const plus=new Set(added),minus=new Set(cleared);
    for(const row of previous){
      const old=JSON.parse(String(row.value)) as {added:number[];cleared:number[]};
      const overlap=old.added.filter(i=>plus.has(i)).length+old.cleared.filter(i=>minus.has(i)).length;
      if(overlap>=.7*Math.max(added.length+cleared.length,old.added.length+old.cleared.length))return;
    }
    const base=this.revision(id);
    for(const i of added)if(base.grid.cells[i]===0)base.grid.cells[i]=100;
    for(const i of cleared)if(base.grid.cells[i]===100)base.grid.cells[i]=0;
    const draft=this.saveDraft(base.floor,base.grid,base.annotations,id);
    this.db.prepare('INSERT INTO lidar_draft VALUES (?,?,?,?)').run(draft.id,id,added.length,cleared.length);
    return draft;
  }
  mapLibrary() {
    const rows = this.db.prepare(`
      SELECT floor.active, (
        SELECT id FROM revision WHERE revision.floor=floor.name ORDER BY created DESC, rowid DESC LIMIT 1
      ) AS latest
      FROM floor ORDER BY floor.name
    `).all() as {active:string|null;latest:string|null}[];
    return rows.flatMap(({active,latest})=>latest?[{active,map:this.revision(latest)}]:[]);
  }
  createFloor(name:string) { this.db.prepare('INSERT OR IGNORE INTO floor(name) VALUES (?)').run(name); }
  saveDraft(floor:string,grid:Grid,annotations:Annotation[]=[],textureSource?:string,textures: (MapTexture&{jpeg:Buffer})[]=[]):Revision {
    if (!this.floors().some(row=>row.name===floor)) throw new Error('Unknown floor');
    const id = randomUUID();
    const file=join(this.directory,'maps',id+'.json');
    writeFileSync(file,JSON.stringify(grid),{flag:'wx',flush:true});
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT INTO revision VALUES (?,?,?,?)').run(id,floor,JSON.stringify(annotations),Date.now());
      if(textureSource)this.db.prepare('INSERT INTO map_texture SELECT ?,slot,id,pose,receivedAt,jpeg FROM map_texture WHERE revision=?').run(id,textureSource);
      for(const frame of textures)this.saveMapTexture(id,frame,frame.jpeg);
      this.db.exec('COMMIT');
    } catch(error) {
      this.db.exec('ROLLBACK');
      unlinkSync(file);
      throw error;
    }
    return {id,floor,grid,annotations};
  }
  revision(id:string):Revision {
    const row = this.db.prepare('SELECT * FROM revision WHERE id=?').get(id) as {id:string;floor:string;annotations:string}|undefined;
    if (!row) throw new Error('Unknown map revision');
    return {id,floor:row.floor,annotations:JSON.parse(row.annotations),grid:JSON.parse(readFileSync(join(this.directory,'maps',id+'.json'),'utf8'))};
  }
  activate(floor:string,id:string) {
    if(this.revision(id).floor!==floor) throw new Error('Revision belongs to another floor');
    this.db.prepare('UPDATE floor SET active=? WHERE name=?').run(id,floor);
  }
  annotate(id:string,annotations:Annotation[]) {
    const current=this.revision(id);
    return this.saveDraft(current.floor,current.grid,annotations,id);
  }
  mapTextures(revision:string):MapTexture[] {
    return this.db.prepare('SELECT slot,id,pose,receivedAt FROM map_texture WHERE revision=? ORDER BY receivedAt DESC,id')
      .all(revision).map(row=>({...row,pose:JSON.parse(String(row.pose))}) as MapTexture);
  }
  mapTextureImage(revision:string,id:string) {
    return this.db.prepare('SELECT jpeg FROM map_texture WHERE revision=? AND id=?').get(revision,id)?.jpeg as Uint8Array|undefined;
  }
  saveMapTexture(revision:string,frame:MapTexture,jpeg:Buffer) {
    this.db.prepare(`INSERT INTO map_texture VALUES (?,?,?,?,?,?)
      ON CONFLICT(revision,slot) DO UPDATE SET id=excluded.id,pose=excluded.pose,receivedAt=excluded.receivedAt,jpeg=excluded.jpeg
      WHERE excluded.receivedAt>=map_texture.receivedAt`).run(revision,frame.slot,frame.id,JSON.stringify(frame.pose),frame.receivedAt,jpeg);
  }
  deleteMapTexture(revision:string,id:string) {
    this.db.prepare('DELETE FROM map_texture WHERE revision=? AND id=?').run(revision,id);
  }
  saveMovement(name:string,segments:Segment[]) { this.db.prepare('INSERT OR REPLACE INTO movement VALUES (?,?)').run(name,JSON.stringify(segments)); }
  movements() {
    return this.db.prepare(`SELECT name, json_array_length(segments) AS segments FROM movement
      WHERE NOT EXISTS (SELECT 1 FROM taught_movement WHERE taught_movement.name=movement.name COLLATE NOCASE)
      UNION ALL SELECT name,json_array_length(steps) FROM taught_movement ORDER BY name`).all();
  }
  teachMovement(name:string,steps:MotorStep[],replace=false) {
    this.db.prepare(`INSERT INTO taught_movement VALUES (?,?)${replace?' ON CONFLICT(name) DO UPDATE SET steps=excluded.steps':''}`)
      .run(name,JSON.stringify(steps));
  }
  taughtMovement(name:string):MotorStep[]|undefined {
    const row=this.db.prepare('SELECT steps FROM taught_movement WHERE name=?').get(name);
    return row&&JSON.parse(String(row.steps));
  }
  builtinMovements(){return this.setting('builtinMovements',defaultMovementNames);}
  hardwareMovements(){
    const recorded=this.db.prepare('SELECT name,json_array_length(steps) AS segments FROM taught_movement ORDER BY name')
      .all() as {name:string;segments:number}[];
    const builtins=Object.values(this.builtinMovements()).filter((name):name is string=>!!name);
    return [...builtins.map(name=>{
      const replacement=recorded.find(item=>item.name.toLowerCase()===name.toLowerCase());
      return replacement?{...replacement,source:'recorded'}:{name,segments:null,source:'builtin'};
    }),...recorded.filter(item=>!builtins.some(name=>name.toLowerCase()===item.name.toLowerCase()))
      .map(item=>({...item,source:'recorded'}))];
  }
  editHardwareMovement(name:string,newName:string|null){
    const names=this.builtinMovements();
    const slot=(Object.keys(names) as Gesture[]).find(key=>names[key]?.toLowerCase()===name.toLowerCase());
    const recorded=this.db.prepare('SELECT name FROM taught_movement WHERE name=?').get(name);
    if(!slot&&!recorded)throw Error('Bewegung nicht gefunden.');
    if(newName&&newName.toLowerCase()!==name.toLowerCase()&&
        this.hardwareMovements().some(item=>item.name.toLowerCase()===newName.toLowerCase()))throw Error('Dieser Bewegungsname ist bereits vergeben.');
    this.db.exec('BEGIN');
    try{
      if(recorded){
        if(newName)this.db.prepare('UPDATE taught_movement SET name=? WHERE name=?').run(newName,name);
        else this.db.prepare('DELETE FROM taught_movement WHERE name=?').run(name);
      }
      if(slot)this.set('builtinMovements',{...names,[slot]:newName});
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  movement(name:string):Segment[]|undefined {
    const row = this.db.prepare('SELECT segments FROM movement WHERE name=?').get(name);
    return row && JSON.parse(String(row.segments));
  }
  setting<T>(name:string,fallback:T):T {
    const row=this.db.prepare('SELECT value FROM setting WHERE name=?').get(name);
    return row ? JSON.parse(String(row.value)) : fallback;
  }
  set(name:string,value:unknown) { this.db.prepare('INSERT OR REPLACE INTO setting VALUES (?,?)').run(name,JSON.stringify(value)); }
}
