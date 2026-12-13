import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {Store} from './store.ts';

const schedule=z.union([z.object({minutes:z.number().int().min(1).max(525600)}),z.object({daily:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)})]);
const change=z.discriminatedUnion('action',[
  z.object({action:z.literal('save'),id:z.string().uuid().optional(),prompt:z.string().trim().min(1).max(2000),schedule}),
  z.object({action:z.literal('toggle'),id:z.string().uuid(),enabled:z.boolean()}),
  z.object({action:z.literal('delete'),id:z.string().uuid()})
]);
export type Routine={id:string;prompt:string;schedule:z.infer<typeof schedule>;enabled:boolean;next:number;last?:number;result?:string};
export function nextRun(plan:Routine['schedule'],now:number){
  if('minutes' in plan)return now+plan.minutes*60000;
  const [h,m]=plan.daily.split(':').map(Number);
  const date=new Date(now);
  date.setHours(h,m,0,0);
  if(+date<=now){date.setDate(date.getDate()+1);date.setHours(h,m,0,0);}
  return +date;
}
export class Cron {
  store:Store;
  active='';
  constructor(store:Store){this.store=store;}
  list(){return this.store.setting<Routine[]>('cron',[]);}
  update(body:unknown,now=Date.now()){
    const input=change.parse(body),rows=this.list();
    const row=rows.find(r=>r.id===input.id);
    if(input.id&&!row)throw Error('Unknown routine');
    if(row&&row.id===this.active)throw Error('Routine is running');
    if(input.action==='save'){
      if(!row&&rows.length>=50)throw Error('Maximum 50 routines');
      const data={prompt:input.prompt,schedule:input.schedule,next:nextRun(input.schedule,now)};
      if(row)Object.assign(row,data,{last:undefined,result:undefined});
      else rows.push({...data,id:randomUUID(),enabled:true});
    }else if(row){
      if(input.action==='delete')rows.splice(rows.indexOf(row),1);
      else {row.enabled=input.enabled;row.next=nextRun(row.schedule,now);}
    }
    this.store.set('cron',rows);
  }
  async tick(now:number,busy:boolean,send:(prompt:string)=>Promise<void>,closed:()=>boolean){
    const rows=this.list(),due=rows.filter(r=>r.enabled&&r.next<=now);
    if(!due.length)return;
    let run:Routine|undefined;
    for(const row of due){
      const late=now-row.next>=60000;
      row.last=now;
      row.next=nextRun(row.schedule,late?now:row.next);
      if(late)row.result='Skipped: missed';
      else if(this.active||busy||run)row.result='Skipped: busy';
      else {run=row;row.result='Started';}
    }
    this.store.set('cron',rows);
    if(!run)return;
    this.active=run.id;
    let result='Agent responded';
    try{await send(run.prompt);}catch{result='Agent error';}finally{this.active='';}
    if(closed())return;
    const current=this.list(),row=current.find(r=>r.id===run.id);
    if(row&&row.last===now){row.result=result;this.store.set('cron',current);}
  }
}
