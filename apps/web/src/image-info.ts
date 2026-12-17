// Read dimensions without allocating decoded pixel buffers. Reject malformed or
// unsupported headers rather than falling back to an unbounded decode.
export function imageInfo(bytes:Uint8Array):{width:number;height:number;animated:boolean;mime:string}{
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const text=(at:number,n:number)=>String.fromCharCode(...bytes.subarray(at,at+n));
  const u16=(at:number)=>view.getUint16(at);
  const u32=(at:number)=>view.getUint32(at);
  const le24=(at:number)=>bytes[at]! | bytes[at+1]!<<8 | bytes[at+2]!<<16;
  const fail=()=>{throw Error('Invalid image header');};
  if(bytes.length<12)return fail();
  if(text(0,8)==='\x89PNG\r\n\x1a\n'){
    if(bytes.length<33 || u32(8)!==13 || text(12,4)!=='IHDR')return fail();
    const width=u32(16),height=u32(20);let animated=false,ended=false;
    for(let at=8;at+12<=bytes.length;){
      const length=u32(at),kind=text(at+4,4);
      if(length>bytes.length-at-12)return fail();
      if(kind==='acTL'){if(length!==8)return fail();animated=true;}
      at+=length+12;
      if(kind==='IEND'){ended=true;break;}
    }
    if(!ended)return fail();
    return {width,height,animated,mime:'image/png'};
  }
  if(text(0,6)==='GIF87a'||text(0,6)==='GIF89a')return {width:view.getUint16(6,true),height:view.getUint16(8,true),animated:true,mime:'image/gif'};
  if(text(0,4)==='RIFF'&&text(8,4)==='WEBP'){
    const end=view.getUint32(4,true)+8;
    if(end!==bytes.length)return fail();
    let width=0,height=0,animated=false;
    for(let at=12;at+8<=end;){
      const kind=text(at,4),length=view.getUint32(at+4,true),data=at+8;
      if(length>end-data)return fail();
      if(kind==='VP8X'){
        if(length<10)return fail();
        animated ||= !!(bytes[data]!&2);width=le24(data+4)+1;height=le24(data+7)+1;
      }else if(kind==='ANIM'||kind==='ANMF')animated=true;
      else if(kind==='VP8 '&&!width){
        if(length<10||text(data+3,3)!=='\x9d\x01\x2a')return fail();
        width=view.getUint16(data+6,true)&0x3fff;height=view.getUint16(data+8,true)&0x3fff;
      }else if(kind==='VP8L'&&!width){
        if(length<5||bytes[data]!==0x2f)return fail();
        const bits=view.getUint32(data+1,true);width=(bits&0x3fff)+1;height=((bits>>>14)&0x3fff)+1;
      }
      at=data+length+(length&1);
    }
    if(!width||!height)return fail();
    return {width,height,animated,mime:'image/webp'};
  }
  if(bytes[0]===255&&bytes[1]===216){
    for(let at=2;at<bytes.length;){
      if(bytes[at++]!==255)return fail();
      while(bytes[at]===255)at++;
      const marker=bytes[at++];
      if(marker===0xda||marker===0xd9)return fail();
      if(marker===0x01||(marker!==undefined&&marker>=0xd0&&marker<=0xd7))continue;
      if(at+2>bytes.length)return fail();
      const length=u16(at);
      if(length<2||length>bytes.length-at)return fail();
      if(marker!==undefined&&[0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){
        if(length<8)return fail();
        return {width:u16(at+5),height:u16(at+3),animated:false,mime:'image/jpeg'};
      }
      at+=length;
    }
  }
  return fail();
}
