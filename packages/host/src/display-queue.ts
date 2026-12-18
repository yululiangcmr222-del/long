// Only for sidebar metadata. Never queue agent work behind display refreshes.
export function displayQueue<T>(lookup:(path:string)=>Promise<T>) {
  const waiting: Array<()=>void> = [];
  let active = 0;
  return async (path:string) => {
    if (active < 2) active++;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try { return await lookup(path); }
    finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}
