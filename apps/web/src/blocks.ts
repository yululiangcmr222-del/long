import {windowSize,windowText} from './output.ts';

export interface Block { text:string; markdown:boolean; display?:string }

// Only the rendered continuation repeats its language/header. Copy-all uses raw text.
function continuations(value:string):Block[] | undefined {
  const fence=/^[ \t]*```[^\n]{0,120}\n/.exec(value)?.[0];
  const table=/^\|[^\n]{1,120}\n\|[ :|\t-]{1,120}\r?\n/.exec(value)?.[0];
  const list=/^\s*(?:[-*+]|\d+[.)])\s+/.test(value);
  if(!fence && !table && !list)return;
  const prefix=fence??table??'';
  const parts:Block[]=[];
  let start=0;
  while(start<value.length){
    const stop=start+windowSize-prefix.length;
    let end=stop>=value.length?value.length:value.lastIndexOf('\n',stop-1)+1;
    if(fence && end<=Math.max(start,prefix.length)){
      end=stop;
      if(/[\uD800-\uDBFF]/.test(value[end-1]!))end--;
    }
    if(end<=start)return;
    if(value.length-start<=windowSize && !value.slice(end).trim())end=value.length;
    const text=value.slice(start,end);
    if(text.length>windowSize)return;
    parts.push({text,markdown:true,display:start?prefix+text:text});
    start=end;
  }
  return parts;
}

// Streaming can also commit a closed fence once its entire line has arrived.
function boundaries(text:string,emit:(end:number)=>void,commitFences=false,splitBeforeFence=false){
  let offset=0,fenced=false;
  while(offset<text.length){
    const newline=text.indexOf('\n',offset);
    if(newline<0)break;
    const lineStart=offset;
    const line=text.slice(offset,newline).trim();
    offset=newline+1;
    if(fenced){
      if(line==='```'){
        fenced=false;
        if(commitFences)emit(offset);
      }
      continue;
    }
    if(line.startsWith('```')){
      if(splitBeforeFence)emit(lineStart);
      fenced=true;continue;
    }
    if(!line)emit(offset);
  }
}

export function stablePrefix(text:string){
  let end=0;
  boundaries(text,n=>{end=n;},true);
  return end;
}

export function splitBlocks(text:string, target=windowSize):Block[] {
  const parts:Block[]=[];
  let start=0;
  function emit(end:number) {
    if(end<=start)return;
    const value=text.slice(start,end);
    start=end;
    if(value.length<=windowSize) parts.push({text:value,markdown:true});
    else {
      const chunks=continuations(value);
      if(chunks)parts.push(...chunks);
      else for(let i=0;i*windowSize<value.length;i++)parts.push({text:windowText(value,i),markdown:false});
    }
  }
  boundaries(text,emit,true,true);
  if(start<text.length)emit(text.length);
  const merged:Block[]=[];
  for(const part of parts){
    const last=merged.at(-1);
    if(last?.markdown && part.markdown && last.display===undefined && part.display===undefined && last.text.length+part.text.length<=target)last.text+=part.text;
    else merged.push(part);
  }
  return merged;
}
