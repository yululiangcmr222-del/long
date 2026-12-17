import type {ChatEvent,ToolCall} from './stream.ts';

type Item={call:ToolCall;since?:number;result?:ChatEvent['result']};

// Preserve expansion even when unrelated calls are omitted from saved history.
export function toolFoldKeys(){
  const counts=new Map<string,number>();
  return (id:string)=>{
    const occurrence=counts.get(id)??0;
    counts.set(id,occurrence+1);
    return `${occurrence}:${id}`;
  };
}

// Match once in call order. A provider can reuse an ID across steps.
export function pendingTools(previous?:Map<string,number[]>){
  const slots=new Map<string,number[]>();
  previous?.forEach((queue,id)=>slots.set(id,queue.slice()));
  return {
    slots,
    add(id:string,index:number){
      const queue=slots.get(id);
      if(queue)queue.push(index);
      else slots.set(id,[index]);
    },
    take(id:string|undefined){
      if(id===undefined)return;
      const queue=slots.get(id);
      if(!queue)return;
      const index=queue.shift();
      if(!queue.length)slots.delete(id);
      return index;
    },
  };
}

// Only copy unresolved slots between immutable published batches.
const pendingByList=new WeakMap<readonly Item[],Map<string,number[]>>();
export function toolBatch(previous:readonly Item[]=[]){
  let list:Item[]|undefined;
  let pending:ReturnType<typeof pendingTools>;
  function writable(){
    if(!list){
      list=previous.slice();
      const cached=pendingByList.get(previous);
      pending=pendingTools(cached);
      if(!cached)previous.forEach(({call,result},i)=>{if(!result)pending.add(call.id,i);});
      pendingByList.set(list,pending.slots);
    }
    return list;
  }
  return {
    add(call:ToolCall,since:number){
      const items=writable();
      pending.add(call.id,items.length);
      items.push({call,since});
      return items;
    },
    finish(result:NonNullable<ChatEvent['result']> & {call:ToolCall}){
      const items=writable();
      const slot=pending.take(result.call.id);
      if(slot===undefined)items.push({call:result.call,result});
      else items[slot]={...items[slot]!,result};
      return items;
    },
  };
}
