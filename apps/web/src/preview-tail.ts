import type {ChatEvent} from './stream.ts';
interface Cursor {id:string;events:ChatEvent[]}
// Server appends immutable events, except the last text/reasoning delta can grow.
export function previewTail(previous:Cursor,next:Cursor):ChatEvent[]|null {
  const length=previous.events.length;
  if(previous.id!==next.id||length>next.events.length)return null;
  const tail=next.events.slice(length);
  const last=previous.events.at(-1);
  if(!last)return tail;
  const current=next.events[length-1]!;
  if(current.type!==last.type)return null;
  if(last.type==='text-delta'||last.type==='reasoning-delta'){
    const before=last.text??'',after=current.text??'';
    if(!after.startsWith(before))return null;
    if(after.length>before.length)tail.unshift({...current,text:after.slice(before.length)});
  }
  return tail;
}
