import {createHash,randomUUID} from 'node:crypto';
import {open,rename,rm,writeFile} from 'node:fs/promises';
import type {BigIntStats} from 'node:fs';
import type {SessionMeta,SessionRecord} from './chat-store.ts';
import {pageStarts} from '@long/shared/history-pages';

export function fileStamp(s:BigIntStats) {
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
}

// Only index the writer's exact layout. Never retain a substring of the source.
export function buildRanges(source:string, parsed:unknown, meta:SessionMeta, record:SessionRecord, stamp:string) {
  if (meta.messageCount < 21 || meta.messageCount > 200_000 ||
      record.messages.some(m=>!m || typeof m.role!=='string')) return;
  const marker='\n  "messages": [\n';
  const start=source.indexOf(marker);
  if(start<0 || JSON.stringify(parsed,null,2)!==source) return;
  const end=source.indexOf('\n  ]',start+marker.length);
  const starts=pageStarts(record.messages);
  const positions:number[]=[];
  let n=0, previous=0, bytes=0;
  const rows=/\n    \{\n/g;
  rows.lastIndex=start+marker.length-1;
  for(let match;(match=rows.exec(source)) && match.index<end;){
    if(n++!==starts[positions.length])continue;
    const at=match.index+1;
    bytes+=Buffer.byteLength(source.slice(previous,at));
    positions.push(bytes);
    previous=at;
  }
  if(n!==meta.messageCount || positions.length!==starts.length)return;
  positions.push(bytes+Buffer.byteLength(source.slice(previous,end)));
  const runs=record.runs ?? [];
  const header=JSON.stringify({meta,runs});
  if(header.length>512_000)return;
  const revision=createHash('sha256').update(JSON.stringify([record.messages,runs,record.model])).digest('hex');
  return {stamp,starts,positions,revision,header,compacted:!!record.compaction};
}

export type RangeIndex=NonNullable<ReturnType<typeof buildRanges>>;
// Reconstruct metadata from the original file, not a second copy of user content.
const limit=512_000;
export async function saveOffsets(path:string,index:RangeIndex,count:number){
  const {stamp,starts,positions,revision}=index;
  const body=JSON.stringify({version:1,stamp,starts,positions,revision,count});
  if(body.length>limit)return;
  const temp=`${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp,createHash('sha256').update(body).digest('hex')+'\n'+body,{flag:'wx',mode:0o600});
    await rename(temp,path);
  } finally {await rm(temp,{force:true}).catch(()=>{});}
}

export async function restoreOffsets(path:string){
  const cache=await open(path+'.ranges','r');
  let raw:string;
  try {
    const s=await cache.stat();
    if(!s.isFile() || s.size>limit+65)return;
    raw=await cache.readFile('utf8');
  } finally {await cache.close();}
  const body=raw.slice(65);
  if(createHash('sha256').update(body).digest('hex')!==raw.slice(0,64))return;
  const {version,stamp,starts,positions,revision,count}=JSON.parse(body) as Omit<RangeIndex,'header'> & {version:number;count:number};
  if(version!==1 || !Number.isSafeInteger(count) || count<21 || count>200_000 ||
    typeof revision!=='string' || !/^[a-f0-9]{64}$/.test(revision) || !Array.isArray(starts) || !Array.isArray(positions) ||
    starts[0]!==0 || starts.length>Math.ceil(count/20) || positions.length!==starts.length+1)return;
  const file=await open(path+'.json','r');
  try {
    const s=await file.stat({bigint:true});
    if(fileStamp(s)!==stamp)return;
    const size=Number(s.size);
    for(const [values,max] of [[starts,count],[positions,size]] as const){
      if(values.some((n,i)=>!Number.isSafeInteger(n) || n<0 || n>=max || (i>0 && n<=values[i-1]!)))return;
    }
    const first=positions[0]!,last=positions.at(-1)!;
    if(first+size-last>limit*2)return;
    const head=Buffer.alloc(first),tail=Buffer.alloc(size-last);
    if((await file.read(head,0,head.length,0)).bytesRead!==head.length ||
      (await file.read(tail,0,tail.length,last)).bytesRead!==tail.length ||
      fileStamp(await file.stat({bigint:true}))!==stamp)return;
    if(!head.toString().endsWith('\n  "messages": [\n') || !tail.toString().startsWith('\n  ]'))return;
    return {parsed:JSON.parse(head.toString()+tail.toString()) as unknown,count,stamp,starts,positions,revision};
  } finally {await file.close();}
}

export async function readRange(path:string,index:RangeIndex,page:number){
  const {positions,starts,revision,stamp}=index;
  const position=starts.length-1-page;
  const offset=starts[position];
  if(offset===undefined)return;
  const start=positions[position]!;
  const length=positions[position+1]!-start-(page>0?2:0); // comma + newline between pages
  const handle=await open(path,'r');
  try {
    if(fileStamp(await handle.stat({bigint:true}))!==stamp)return;
    const data=Buffer.allocUnsafe(length);
    for(let done=0;done<length;){
      const {bytesRead}=await handle.read(data,done,length-done,start+done);
      if(!bytesRead)return;
      done+=bytesRead;
    }
    if(fileStamp(await handle.stat({bigint:true}))!==stamp)return;
    const messages:SessionRecord['messages']=JSON.parse(`[${data.toString('utf8')}]`);
    const {meta,runs}=JSON.parse(index.header) as {meta:SessionMeta;runs:NonNullable<SessionRecord['runs']>};
    if(messages.length!==(starts[position+1]??meta.messageCount)-offset)return;
    return {meta,runs,messages,offset,revision,starts,bytesRead:length,compacted:index.compacted,stamp};
  } finally {await handle.close();}
}
