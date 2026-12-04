import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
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
      CREATE TABLE IF NOT EXISTS movement(name TEXT PRIMARY KEY, segments TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS setting(name TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }
  floors() { return this.db.prepare('SELECT * FROM floor ORDER BY name').all() as {name:string;active:string|null}[]; }
  revisions(floor:string) { return this.db.prepare('SELECT id, created FROM revision WHERE floor=? ORDER BY created DESC').all(floor); }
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
