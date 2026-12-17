import {test} from 'node:test';
import assert from 'node:assert/strict';
import {imageInfo} from '../apps/web/src/image-info.ts';

function chunk(kind:string,data:Buffer){const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(kind,4);data.copy(b,8);return b;}
function png(animated=false){const h=Buffer.alloc(13);h.writeUInt32BE(4000);h.writeUInt32BE(1000,4);return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',h),...(animated?[chunk('acTL',Buffer.alloc(8))]:[]),chunk('IEND',Buffer.alloc(0))]);}
function webp(animated=false){const b=Buffer.alloc(30);b.write('RIFF');b.writeUInt32LE(22,4);b.write('WEBPVP8X',8);b.writeUInt32LE(10,16);b[20]=animated?2:0;b.writeUIntLE(3999,24,3);b.writeUIntLE(999,27,3);return b;}
test('reads PNG and WebP dimensions and preserves animation classification',()=>{
  for(const animated of [false,true]){
    assert.deepEqual(imageInfo(png(animated)),{width:4000,height:1000,animated,mime:'image/png'});
    assert.deepEqual(imageInfo(webp(animated)),{width:4000,height:1000,animated,mime:'image/webp'});
  }
});
test('reads JPEG frame size and conservatively preserves GIF',()=>{
  assert.deepEqual(imageInfo(Buffer.from([255,216,255,192,0,8,8,3,232,15,160,1])),{width:4000,height:1000,animated:false,mime:'image/jpeg'});
  const gif=Buffer.alloc(13);gif.write('GIF89a');gif.writeUInt16LE(100,6);gif.writeUInt16LE(200,8);
  assert.deepEqual(imageInfo(gif),{width:100,height:200,animated:true,mime:'image/gif'});
});
test('rejects truncated chunks and malformed headers before decode',()=>{
  for(const file of [png(),webp()])for(let end=0;end<file.length;end++)assert.throws(()=>imageInfo(file.subarray(0,end)));
  const corrupt=png();corrupt.writeUInt32BE(0xffffffff,8);assert.throws(()=>imageInfo(corrupt));
  assert.throws(()=>imageInfo(Buffer.alloc(40)));
});
