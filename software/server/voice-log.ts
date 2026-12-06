import type {DatabaseSync} from 'node:sqlite';

export type VoiceTool = {id:string;name:string;status:'running'|'completed'|'error';input?:string;result?:string};
export type VoiceTurn = {
  id:number;createdAt:number;transcript:string;reply:string;
  status:'queued'|'running'|'completed'|'error';error:string|null;tools:VoiceTool[];
};

export class VoiceLog {
  private readonly db:DatabaseSync;

  constructor(db:DatabaseSync) {
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS voice_turn (
      id INTEGER PRIMARY KEY, createdAt INTEGER NOT NULL, transcript TEXT NOT NULL,
      reply TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'queued',
      error TEXT, tools TEXT NOT NULL DEFAULT '[]'
    )`);
    db.prepare("UPDATE voice_turn SET status='error', error='Dashboard restarted' WHERE status IN ('queued','running')").run();
  }

  add(transcript:string) {
    return Number(this.db.prepare('INSERT INTO voice_turn (createdAt, transcript) VALUES (?,?)').run(Date.now(),transcript).lastInsertRowid);
  }

  status(id:number,status:VoiceTurn['status'],error:string|null=null) {
    this.db.prepare('UPDATE voice_turn SET status=?, error=? WHERE id=?').run(status,error,id);
  }

  append(id:number,text:string) {
    this.db.prepare('UPDATE voice_turn SET reply=reply||? WHERE id=?').run(text,id);
  }

  tools(id:number,tools:VoiceTool[]) {
    this.db.prepare('UPDATE voice_turn SET tools=? WHERE id=?').run(JSON.stringify(tools),id);
  }

  list(before:number) {
    const rows=this.db.prepare('SELECT * FROM voice_turn WHERE id<? ORDER BY id DESC LIMIT 51').all(before) as unknown as (Omit<VoiceTurn,'tools'>&{tools:string})[];
    const turns=rows.slice(0,50).map(row=>({...row,tools:JSON.parse(row.tools) as VoiceTool[]}));
    return {turns,next:rows.length>50?turns.at(-1)!.id:null};
  }
}
