import { getLocale, t } from './i18n.js';

/** Opt-in progress. A closed stream is not proof of a committed checkpoint. */
export async function requestCompact(url, instructions, signal, progress, locale = getLocale(), translate = t) {
  const response = await fetch(url, {method:'POST', signal, redirect:'error',
    headers:{'content-type':'application/json',accept:'application/x-ndjson','x-long-locale':locale},
    body:JSON.stringify({instructions})});
  if (!response.ok) {
    const payload = await response.json().catch(()=>({}));
    throw new Error(payload.error ?? `HTTP ${response.status}`);
  }
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) return response.json();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) throw new Error(translate('activity.compactDisconnected'));
      buffer += decoder.decode(value, {stream:true});
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const event = JSON.parse(buffer.slice(0,end));
        buffer = buffer.slice(end+1);
        if (event.error) throw new Error(event.error);
        if (event.result) return event.result;
        if (event.progress) progress(event.progress);
      }
    }
  } finally { await reader.cancel().catch(()=>{}); }
}
