interface State {
  draft?:string;
  images?:readonly string[];
  uploading?:boolean;
  busy?:boolean;
  subscribed?:boolean;
  pending?:boolean;
  failure?:boolean;
}

// Map order is last access order. Only idle entries count towards the limit.
export function trimIdle<T>(channels:Map<string,T>, limit:number, state:(item:T)=>State){
  if(channels.size<=limit)return;
  const idle:string[]=[];
  for(const [id,item] of channels){
    const s=state(item);
    if(!s.draft && !s.images?.length && !s.uploading && !s.busy && !s.subscribed && !s.pending && !s.failure)idle.push(id);
  }
  for(const id of idle.slice(0,Math.max(0,idle.length-limit)))channels.delete(id);
}
