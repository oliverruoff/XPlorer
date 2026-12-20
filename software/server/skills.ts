import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import {z} from 'zod';
import type {ToolDefinition} from '@earendil-works/pi-coding-agent';

const bundled=fileURLToPath(new URL('../skills/',import.meta.url));
const id=z.string().max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const variable=z.string().max(80).regex(/^[A-Z][A-Z0-9_]*$/).refine(key=>! /^(PATH$|HOME$|LD_|PYTHON|DYLD_|GCONV_|LOCPATH|GLIBC_|BASH_ENV|NODE_|XPLORER_)/.test(key));
const markdown=z.string().trim().min(1).max(32000);
const variables=z.array(variable).max(24).default([]);
const manifest=z.object({name:id,description:z.string().trim().min(1).max(1024),metadata:z.object({
  requiredEnv:variables,optionalEnv:variables
}).optional()});
function describe(text:string) {
  const match=/^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(text.trim().replaceAll('\r\n','\n'));
  if(!match||!match[2].trim()) throw new Error('Include YAML frontmatter and instructions.');
  const {name,description,metadata}=manifest.parse(parse(match[1],{maxAliasCount:0}));
  // Older skills document variable names using fenced .env examples instead of metadata.
  const examples=Array.from(text.matchAll(/```env\s*\n([\s\S]*?)```/g),match=>match[1]);
  const inferred=Array.from(examples.join('\n').matchAll(/^([A-Z][A-Z0-9_]*)=/gm),match=>match[1]);
  const required=name==='home-assistant'?['HOME_ASSISTANT_TOKEN']:metadata?.requiredEnv??variables.parse([...new Set(inferred)]);
  const optional=name==='home-assistant'?['HOME_ASSISTANT_URL']:metadata?.optionalEnv??[];
  return {name,description,required,keys:[...new Set([...required,...optional])]};
}
const defaults=['memory','home-assistant','bewegungen-lernen'].map(name=>readFileSync(resolve(bundled,name,'SKILL.md'),'utf8'));
type Entry={text:string;enabled:boolean;env:Record<string,string>;builtin:boolean};
const update=z.discriminatedUnion('action',[
  z.object({action:z.literal('add'),text:markdown}),
  z.object({action:z.literal('remove'),name:id}),
  z.object({action:z.literal('save'),name:id,enabled:z.boolean(),env:z.record(variable,z.string().trim().max(4096).regex(/^[^\0\r\n]*$/))})
]);
const invocation=z.object({action:z.enum(['list','read','run','propose']),name:id.optional(),args:z.array(z.string().max(16000).regex(/^[^\0]*$/)).max(48).optional(),text:markdown.optional()});
const runFile=promisify(execFile);

export class Skills {
  file:string;
  directory:string;
  constructor(directory:string) {
    this.directory=resolve(directory);
    this.file=resolve(directory,'skills.json');
  }
  private entries() {
    const saved:Entry[]=existsSync(this.file)?JSON.parse(readFileSync(this.file,'utf8')):[];
    return [...defaults.map(text=>{
      const name=describe(text).name;
      const entry=saved.find(item=>item.builtin&&describe(item.text).name===name);
      return {text,builtin:true,enabled:entry?.enabled??(name!=='home-assistant'),env:entry?.env??{}};
    }),...saved.filter(item=>!item.builtin)];
  }
  private runner(name:string) {
    if(name==='memory') return resolve(bundled,'memory/scripts/memory_tool.py');
    if(name==='home-assistant') return resolve(bundled,'home-assistant/scripts/home_assistant.py');
    return resolve(bundled,'runners',name+'.py');
  }
  list() {
    return this.entries().map(({text,enabled,env,builtin})=>{
      const spec=describe(text);
      return {...spec,text,enabled,builtin,runner:existsSync(this.runner(spec.name)),configured:Object.keys(env),
        url:spec.name==='home-assistant'?env.HOME_ASSISTANT_URL:undefined};
    });
  }
  change(input:unknown) {
    const data=update.parse(input);
    const entries=this.entries();
    const name=data.action==='add'?describe(data.text).name:data.name;
    const entry=entries.find(item=>describe(item.text).name===name);
    if(data.action==='add') {
      if(entry||entries.length>=50) throw new Error('Duplicate skill name or skill limit reached.');
      entries.push({text:data.text,builtin:false,enabled:false,env:{}});
    } else if(!entry) throw new Error('Unknown skill.');
    else if(data.action==='remove') {
      if(entry.builtin) throw new Error('Cannot remove a bundled skill.');
      entries.splice(entries.indexOf(entry),1);
    } else {
      const {required,keys}=describe(entry.text);
      const oldUrl=entry.env.HOME_ASSISTANT_URL;
      for(const [key,value] of Object.entries(data.env)) {
        if(!keys.includes(key)) throw new Error('Undeclared variable.');
        if(value) entry.env[key]=value; else delete entry.env[key];
      }
      if(name==='home-assistant') {
        const address=entry.env.HOME_ASSISTANT_URL;
        if(address) {
          const url=new URL(address);
          if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash) throw new Error('Invalid Home Assistant URL.');
        }
        if(oldUrl!==address&&entry.env.HOME_ASSISTANT_TOKEN&&!data.env.HOME_ASSISTANT_TOKEN) throw new Error('Re-enter the token when changing the server.');
      }
      if(data.enabled&&required.some(key=>!entry.env[key])) throw new Error('Fill in the required variables first.');
      entry.enabled=data.enabled;
    }
    const temp=this.file+'.'+randomUUID();
    try {
      writeFileSync(temp,JSON.stringify(entries),{flag:'wx',mode:0o600,flush:true});
      renameSync(temp,this.file);
    } finally {rmSync(temp,{force:true});}
    return this.list();
  }
  async invoke(input:unknown,signal?:AbortSignal,allowProposal=false) {
    const {action,name,args=[],text}=invocation.parse(input);
    if(action==='propose') {
      if(!allowProposal) throw new Error('Use the Pi terminal to propose skills.');
      this.change({action:'add',text});
      return 'Draft saved. Ask the owner to review and enable it under Settings → Skills.';
    }
    if(action==='list') return JSON.stringify(this.list().filter(s=>s.enabled).map(({name,description,runner})=>({name,description,runner})));
    const entry=this.entries().find(item=>item.enabled&&describe(item.text).name===name);
    if(!entry||!name) throw new Error('Skill disabled or unavailable.');
    if(action==='read') return entry.text;
    const runner=this.runner(name);
    if(!existsSync(runner)) throw new Error('Instructions only. No local runner installed.');
    // Do not allow arbitrary JSON file reads (including abbreviated argparse options).
    if(name==='home-assistant'&&args.some(arg=>arg.startsWith('--config')&&!/^--config-json(=|$)/.test(arg))) throw new Error('Use --config-json only.');
    const env:NodeJS.ProcessEnv={LANG:'C.UTF-8',PATH:'/usr/bin:/bin',...entry.env};
    if(name==='memory') env.MEMORY_DIR=resolve(this.directory,'memory');
    let output:string;
    try {
      const result=await runFile('/usr/bin/python3',['-I',runner,...args],{env,cwd:this.directory,signal,timeout:35000,maxBuffer:4_000_000});
      output=result.stdout;
    } catch {throw new Error('Skill failed. Check arguments, Python dependencies and connection.');}
    for(const value of Object.values(entry.env)) output=output.replaceAll(value,'[redacted]');
    return output.length>24000?output.slice(0,24000)+'\n[truncated; narrow the query]':output;
  }
}

export function skillTool(directory:string,terminal=false) {
  const skills=new Skills(directory);
  return {
    name:'robot_skill',label:'Robot skills',
    description:'List active skills, read their SKILL.md, or run the approved script using args (CLI arguments only, no interpreter or script path).'+(terminal?' Propose a new disabled SKILL.md via text; never include secret values.':''),
    parameters:z.toJSONSchema(invocation) as ToolDefinition['parameters'],
    async execute(_id,args,signal) {
      const text=await skills.invoke(args,signal,terminal);
      return {content:[{type:'text',text}],details:null};
    }
  } satisfies ToolDefinition;
}
