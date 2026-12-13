import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, readFileSync, writeFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {voltageHistoryWindow} from './battery.ts';
import type {PowerSample} from './hardware.ts';
import type {Annotation, Grid, Revision, Segment} from './schema.ts';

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
      CREATE TABLE IF NOT EXISTS movement(name TEXT PRIMARY KEY, segments TEXT NOT NULL);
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
  revisions(floor:string) { return this.db.prepare('SELECT r.id, r.created, d.added, d.cleared FROM revision r LEFT JOIN lidar_draft d ON d.id=r.id WHERE r.floor=? ORDER BY r.created DESC, r.rowid DESC').all(floor); }
  deleteRevision(floor:string,id:string){
    const row=this.floors().find(f=>f.name===floor);
    if(!row||row.active===id||this.revisions(floor).length<=1||this.revision(id).floor!==floor)throw Error('Aktive, letzte oder fremde Version kann nicht gelöscht werden.');
    this.db.prepare('DELETE FROM revision WHERE id=? AND floor=?').run(id,floor);
    unlinkSync(join(this.directory,'maps',id+'.json'));
  }
  lidarDraft(id:string,added:number[],cleared:number[]){
    if(!this.floors().some(f=>f.active===id)||this.db.prepare('SELECT 1 FROM lidar_draft WHERE base=?').get(id))return;
    const base=this.revision(id);
    for(const i of added)if(base.grid.cells[i]===0)base.grid.cells[i]=100;
    for(const i of cleared)if(base.grid.cells[i]===100)base.grid.cells[i]=0;
    const draft=this.saveDraft(base.floor,base.grid,base.annotations);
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
  saveDraft(floor:string,grid:Grid,annotations:Annotation[]=[]):Revision {
    if (!this.floors().some(row=>row.name===floor)) throw new Error('Unknown floor');
    const id = randomUUID();
    writeFileSync(join(this.directory,'maps',id+'.json'),JSON.stringify(grid),{flag:'wx',flush:true});
    this.db.prepare('INSERT INTO revision VALUES (?,?,?,?)').run(id,floor,JSON.stringify(annotations),Date.now());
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
    return this.saveDraft(current.floor,current.grid,annotations);
  }
  saveMovement(name:string,segments:Segment[]) { this.db.prepare('INSERT OR REPLACE INTO movement VALUES (?,?)').run(name,JSON.stringify(segments)); }
  movements() {
    return this.db.prepare('SELECT name, json_array_length(segments) AS segments FROM movement ORDER BY name').all();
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
