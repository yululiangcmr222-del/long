import {t} from '@long/shared/i18n';
import {resolveErrorOptions} from '@long/shared/error-locale';
import {shellCardContent,codeCardContent} from '@long/shared/shell-card';

// Read-only compatibility with old records. New results already carry final text.
export interface ToolDisplay {
  content?:string; displayContent?:string; isError?:boolean;
  diagnostic?:{kind:string;milliseconds?:number};
  failure?:{key?:string;reason?:string;options?:Record<string,unknown>};
  outputPreview?:{head:string;tail:string;omitted:number};
}
export function toolText(name:string|undefined,result:ToolDisplay){
  const {diagnostic,failure,outputPreview:p}=result;
  const text=String(result.displayContent??result.content??'');
  if(result.isError && diagnostic && ['timeout','cancelTimeout'].includes(diagnostic.kind)&&Number.isFinite(diagnostic.milliseconds))return text;
  if(failure){
    const reason=failure.key?t(failure.key,resolveErrorOptions(failure.options??{})):failure.reason;
    if(reason)return t('feedback.toolFailed',{tool:name??t('feedback.tool'),reason});
  }
  if(p&&!result.displayContent)return `${p.head}\n${t('feedback.outputOmitted',{count:p.omitted})}\n${p.tail}`;
  return name==='bash'?shellCardContent(text):name==='run_js'?codeCardContent(text):text;
}
export function durationLabel(ms:number){
  if(ms<1000)return `${Math.round(ms)}ms`;
  if(ms<60000)return `${(ms/1000).toFixed(1)}s`;
  return `${Math.floor(ms/60000)}m${Math.round(ms%60000/1000)}s`;
}
