import type {HistoryMessage} from './history.ts';

// Page-local offsets. The persisted run index, not intermediate model text,
// closes a reply. Terminal calls may still have results after that index.
export function replyGroups(messages:readonly HistoryMessage[],offset:number,ends:ReadonlySet<number>){
  const groups:number[][]=[];
  let reply:number[]|undefined,ended=false;
  messages.forEach((message,i)=>{
    if(message.role==='user'){
      if(message.internal)return;
      groups.push([i]);reply=undefined;ended=false;
      return;
    }
    if(message.role!=='assistant'&&message.role!=='tool')return;
    if(!reply||(ended&&message.role==='assistant')){reply=[];groups.push(reply);ended=false;}
    reply.push(i);
    if(ends.has(offset+i))ended=true;
  });
  return groups;
}
