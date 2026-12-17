import {imageInfo} from './image-info';
import {t} from '../../../examples/web/i18n.js';

const encodedLimit=4.5*1024*1024;
export function imageSize(width:number,height:number){
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<1||height<1||width*height>40_000_000)throw Error(t('reader.imagePixels'));
  const ratio=Math.min(1,2000/width,2000/height);
  return {width:Math.max(1,Math.round(width*ratio)),height:Math.max(1,Math.round(height*ratio))};
}
function dataURL(blob:Blob):Promise<string>{
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(Error(t('feedback.imageRead')));
    reader.readAsDataURL(blob);
  });
}
export async function prepareImage(file:File):Promise<{url:string;changed:boolean;flattened?:boolean}>{
  if(!file.size || file.size>20*1024*1024)throw Error(t('reader.imageSourceSize'));
  let info:ReturnType<typeof imageInfo>|undefined;
  // Inspection is an early resource check, not a second image decoder.
  try{info=imageInfo(new Uint8Array(await file.arrayBuffer()));}catch{/* Defer to the browser decoder. */}
  if(info)imageSize(info.width,info.height);
  const source=info?new Blob([file],{type:info.mime}):file;
  let bitmap:ImageBitmap|HTMLImageElement;
  let objectURL:string|undefined;
  try{bitmap=await createImageBitmap(source);}catch{
    objectURL=URL.createObjectURL(source);
    const image=new Image();image.src=objectURL;
    try{await image.decode();bitmap=image;}catch{URL.revokeObjectURL(objectURL);throw Error(t('feedback.imageRead'));}
  }
  const canvas=document.createElement('canvas');
  try{
    let size=imageSize(bitmap.width,bitmap.height);
    if(info && !info.animated && size.width===bitmap.width && size.height===bitmap.height && Math.ceil(file.size/3)*4<encodedLimit)
      return {url:await dataURL(source),changed:false};
    const context=canvas.getContext('2d');
    if(!context)throw Error(t('feedback.imageRead'));
    while(true){
      canvas.width=size.width;canvas.height=size.height;
      context.drawImage(bitmap,0,0,size.width,size.height);
      const encode=(type:string,quality?:number)=>new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,type,quality));
      // Prefer lossless output for screenshots and retain transparency.
      const png=await encode('image/png');
      if(png && Math.ceil(png.size/3)*4<encodedLimit)return {url:await dataURL(png),changed:true,flattened:info?.animated};
      for(const quality of [.85,.7,.55]){
        const webp=await encode('image/webp',quality);
        if(webp && Math.ceil(webp.size/3)*4<encodedLimit)return {url:await dataURL(webp),changed:true,flattened:info?.animated};
      }
      if(size.width===1&&size.height===1)throw Error(t('feedback.imageRead'));
      size={width:Math.max(1,Math.floor(size.width*.75)),height:Math.max(1,Math.floor(size.height*.75))};
    }
  }finally{if('close' in bitmap)bitmap.close();if(objectURL)URL.revokeObjectURL(objectURL);canvas.width=canvas.height=0;}
}
