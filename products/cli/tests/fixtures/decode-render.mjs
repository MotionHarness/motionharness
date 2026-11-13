import {createRequire} from 'node:module';
const require=createRequire(new URL('../../../../packages/renderer/package.json',import.meta.url));
const {Input,BufferSource,ALL_FORMATS,EncodedPacketSink}=require('mediabunny');
export async function decodeVideo(page,bytes,{preview=false}={}){
 const input=new Input({source:new BufferSource(bytes),formats:ALL_FORMATS});
 try{
  const track=await input.getPrimaryVideoTrack(),config=await track.getDecoderConfig(),packets=[];
  for await(const packet of new EncodedPacketSink(track).packets())packets.push({type:packet.type,timestamp:Math.round(packet.timestamp*1e6),duration:Math.round(packet.duration*1e6),data:Buffer.from(packet.data).toString('base64')});
  return await page.evaluate(async({config,packets,preview})=>{
   const raw=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0)),pending=[];let error;
   const canvas=document.createElement('canvas'),context=canvas.getContext('2d',{willReadFrequently:true});
   const decoder=new VideoDecoder({error:value=>{error=value;},output(frame){try{
    canvas.width=frame.displayWidth;canvas.height=frame.displayHeight;context.drawImage(frame,0,0);
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data,timestamp=frame.timestamp,width=frame.displayWidth,height=frame.displayHeight,png=preview&&pending.length===0?canvas.toDataURL('image/png'):undefined;
    pending.push(crypto.subtle.digest('SHA-256',pixels).then(hash=>({timestamp,width,height,sha256:[...new Uint8Array(hash)].map(v=>v.toString(16).padStart(2,'0')).join(''),...(png?{png}:{})})));
   }finally{frame.close();}}});
   try{decoder.configure({...config,description:raw(config.description)});for(const packet of packets){decoder.decode(new EncodedVideoChunk({...packet,data:raw(packet.data)}));while(decoder.decodeQueueSize>2)await new Promise(resolve=>setTimeout(resolve,5));if(error)throw error;}await decoder.flush();if(error)throw error;return (await Promise.all(pending)).sort((a,b)=>a.timestamp-b.timestamp);}finally{decoder.close();}
  },{config:{...config,description:Buffer.from(config.description).toString('base64')},packets,preview});
 }finally{input.dispose();}
}
