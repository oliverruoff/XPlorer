import type {MessageEndEvent,ToolExecutionEndEvent,ToolExecutionStartEvent} from '@earendil-works/pi-coding-agent';
import type {RecoveryEntry} from '../server/recovery.ts';

export function recoveryEntry(event:MessageEndEvent|ToolExecutionStartEvent|ToolExecutionEndEvent):RecoveryEntry|null{
  if(event.type==='message_end'){
    if(event.message.role!=='assistant')return null;
    const text=event.message.content.flatMap(part=>part.type==='text'?[part.text]:[]).join('\n').trim();
    return text?{kind:'assistant',text:text.slice(0,4000)}:null;
  }
  if(event.type==='tool_execution_start'){
    return {kind:'tool-call',tool:event.toolName,text:JSON.stringify(event.args)?.slice(0,4000)??''};
  }
  const text=event.result?.content?.flatMap((part:{type:string;text?:string})=>
    part.type==='text'&&part.text?[part.text]:[]).join('\n').slice(0,4000);
  return {kind:'tool-result',tool:event.toolName,text:text||(event.isError?'Aufruf fehlgeschlagen.':'Ergebnis ohne Text.')};
}
