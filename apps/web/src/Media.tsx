import {useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {t} from '../../../examples/web/i18n.js';
import {renderEditDiff} from '../../../examples/web/edit-diff.js';
import {TextWindow} from './TextWindow';
import type {ToolCall} from './stream';

type HistoryImage = {session:string;page:number;revision:string;index:number;slot:number;identity?:string};
export function Photo({src:source,size=120}:{src:string|HistoryImage;size?:number}) {
  const [open,setOpen]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const [failed,setFailed]=useState<string>();
  const [retryFor,setRetryFor]=useState<string>();
  useLayoutEffect(()=>{if(open)dialog.current?.showModal();},[open]);
  if(typeof source==='string' && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(source))return null;
  const original=typeof source==='string'?source:`/api/sessions/${encodeURIComponent(source.session)}?${new URLSearchParams({
    historyPage:String(source.page),image:`${source.index}:${source.slot}`,revision:source.revision,
  })}`;
  const src=retryFor===original&&typeof source!=='string'&&source.identity?`${original}&identity=${source.identity}`:original;
  const retry=failed===src;
  return <><button type="button" className="reader-photo" data-photo-retry={retry||undefined}
    onClick={()=>{if(retry){setRetryFor(original);setFailed(undefined);}else setOpen(true);}}>
    {retry ? <span style={{display:'inline-grid',width:size,minHeight:size,placeItems:'center'}} title={t('reader.failed')}>{t('reader.retry')}</span>
      : <img src={src} onError={()=>setFailed(src)} loading="lazy" width={size} height={size} alt={t('reader.photo')}/>}
  </button>{open && createPortal(<dialog ref={dialog} aria-label={t('reader.photo')} className="reader-preview" onClose={()=>setOpen(false)} onClick={()=>dialog.current?.close()}>
    <button aria-label={t('reader.close')}>×</button><img src={src} alt={t('reader.photo')} onError={()=>{setFailed(src);dialog.current?.close();}}/>
  </dialog>,document.body)}</>;
}

function Diff({text,found}:{text:string;found:(value:boolean)=>void}) {
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const diff=renderEditDiff(text);
    ref.current!.replaceChildren(...(diff?[diff]:[]));
    found(!!diff);
  },[text]);
  return <div className="edit-output" ref={ref}/>;
}

export function ToolBody({call,text,error}:{call?:ToolCall;text:string;error?:boolean}) {
  const [checked,setChecked]=useState<{source:string;valid:boolean}>();
  const [showArgs,setShowArgs]=useState(false);
  const canDiff=call?.name==='edit'&&!error&&text.length<=500000;
  const hasDiff=canDiff && checked?.source===text && checked.valid;
  const pending=canDiff && checked?.source!==text;
  const args=!pending && (!hasDiff || showArgs) && call?.arguments!==undefined&&<div data-tool-args><TextWindow text={typeof call.arguments==='string'?call.arguments:JSON.stringify(call.arguments,null,2)}/></div>;
  return <>
    {canDiff&&<Diff text={text} found={valid=>setChecked({source:text,valid})}/>}
    {pending ? null : hasDiff ? <details onToggle={e=>setShowArgs(e.currentTarget.open)}><summary>{t('reader.params')}</summary>{showArgs&&args}</details> : <>{args}{text&&<TextWindow text={text}/>}</>}
  </>;
}
