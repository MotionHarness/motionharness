/** Apple M4A can describe priming/padding in iTunSMPB instead of an edit list.
 * Read its actual container path; never search arbitrary media packet contents.
 * Edit lists take precedence, so already shifted decoder timestamps stay intact. */
type AudioWindow = {start:number;length:number;total:number};

export function appleAudioWindow(bytes:ArrayBuffer):AudioWindow|undefined {
 const data=new Uint8Array(bytes);
 if(data.length<16||new TextDecoder().decode(data.subarray(4,8))!=='ftyp')return;
 return movieAudioWindow(data);
}

// URL readers can inspect just the moov box, without pulling media packets.
export function movieAudioWindow(data:Uint8Array):AudioWindow|undefined {
 const view=new DataView(data.buffer,data.byteOffset,data.byteLength),text=(a:number,b:number)=>new TextDecoder().decode(data.subarray(a,b));
 type Box={type:string;start:number;end:number};
 const boxes=(from:number,end:number):Box[]=>{const result:Box[]=[];for(let at=from;at+8<=end;){let size=view.getUint32(at),header=8;if(size===1){if(at+16>end)return [];size=Number(view.getBigUint64(at+8));header=16;}else if(size===0)size=end-at;if(!Number.isSafeInteger(size)||size<header||size>end-at)return [];result.push({type:text(at+4,at+8),start:at+header,end:at+size});at+=size;}return result;};
 const moov=boxes(0,data.length).find(box=>box.type==='moov');if(!moov)return;
 const children=boxes(moov.start,moov.end),tracks=children.filter(box=>box.type==='trak');let audio=0;
 for(const track of tracks){const contents=boxes(track.start,track.end),mdia=contents.find(box=>box.type==='mdia');if(!mdia)continue;const handler=boxes(mdia.start,mdia.end).find(box=>box.type==='hdlr');if(handler&&handler.end-handler.start>=12&&text(handler.start+8,handler.start+12)==='soun'){audio++;if(contents.some(box=>box.type==='edts'))return;}}
 // Movie-level gapless metadata cannot identify one stream among several.
 if(audio!==1)return;
 const udta=children.find(box=>box.type==='udta'),meta=(udta?boxes(udta.start,udta.end):children).find(box=>box.type==='meta');if(!meta||meta.end-meta.start<4)return;
 const ilst=boxes(meta.start+(view.getUint32(meta.start)===0?4:0),meta.end).find(box=>box.type==='ilst');if(!ilst)return;
 for(const item of boxes(ilst.start,ilst.end).filter(box=>box.type==='----')){
  const fields=boxes(item.start,item.end),mean=fields.find(box=>box.type==='mean'),name=fields.find(box=>box.type==='name'),value=fields.find(box=>box.type==='data');
  if(!mean||!name||!value||text(mean.start+4,mean.end)!=='com.apple.iTunes'||text(name.start+4,name.end)!=='iTunSMPB')continue;
  const parts=text(value.start+8,value.end).trim().split(/\s+/);if(parts.length<4||parts.slice(0,4).some(part=>!/^[a-f\d]{8,16}$/i.test(part)))return;
  const [start,padding,length]=parts.slice(1,4).map(part=>Number.parseInt(part,16)),total=start+padding+length;
  if([start,padding,length,total].every(Number.isSafeInteger)&&start>=0&&padding>=0&&length>0)return {start,length,total};
 }
}
