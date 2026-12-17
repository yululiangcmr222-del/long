let worker:Worker|undefined;
let sequence=0;
const pending=new Map<number,Element>();
function highlight(code:Element){
  const language=code.parentElement?.dataset.lang;
  const text=code.textContent;
  if(!language || !text || text.length>16384)return;
  try {
    if(!worker){
      worker=new Worker(new URL('./highlight.worker.ts',import.meta.url),{type:'module'});
      worker.onmessage=({data:{id,html}})=>{
        const node=pending.get(id);
        pending.delete(id);
        if(node?.isConnected && html)node.innerHTML=html;
      };
      worker.onerror=()=>{pending.clear();worker?.terminate();worker=undefined;};
    }
    worker.postMessage({id:++sequence,text,language});
    pending.set(sequence,code);
  } catch { /* Code remains readable without Workers. */ }
}
export function watchCode(container:HTMLElement){
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);highlight(entry.target);}
  },{rootMargin:'200px'});
  const nodes=container.querySelectorAll('pre[data-lang] > code');
  for(const code of nodes)observer.observe(code);
  return ()=>{
    observer.disconnect();
    for(const [id,node] of pending)if(container.contains(node))pending.delete(id);
  };
}
