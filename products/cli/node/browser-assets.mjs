// Browser-only original validation and derived previews; called by the Rust host.
async function readOriginal(source, signal) {
  const response = await fetch(source, {signal});
  if (!response.ok) throw new Error('Cannot read original for validation');
  return response.arrayBuffer();
}

export async function inspectOriginal({source:original,kind,mime,bytes:size,imageTools,audioTools,thumbnail=false,thumbnailFit="contain"}) {
      const signal=AbortSignal.timeout(15000);
      let url,video,image,face,timer;
      const work=(async()=>{
        const result={kind,mime,bytes:size};let source;
        if(kind==='audio'){
          const bytes=await readOriginal(original,signal);
          const media=await import(audioTools),streams=await media.inspectAudioOriginal(bytes);
          const decoded=await media.decodeAudioOriginal(bytes,0,signal);
          Object.assign(result,{duration:decoded.duration,channels:streams[0].channels,sampleRate:streams[0].sampleRate,codec:streams[0].codec,streams});
          const canvas=document.createElement('canvas');canvas.width=256;canvas.height=96;const ctx=canvas.getContext('2d');ctx.fillStyle='#363d48';const samples=decoded.getChannelData(0);for(let x=0;x<256;x++){const a=Math.floor(x*samples.length/256),b=Math.floor((x+1)*samples.length/256);let peak=0;for(let n=a;n<b;n++)peak=Math.max(peak,Math.abs(samples[n]));ctx.fillRect(x,48-peak*44,1,Math.max(1,peak*88));}result.thumbnail=canvas.toDataURL('image/png').split(',')[1];
        }else if(kind==='font'){
          const bytes=await readOriginal(original,signal);
          face=new FontFace('mh-library-preview',bytes);await face.load();document.fonts.add(face);await document.fonts.ready;
        }else if(kind==='video'){
          video=document.createElement('video');video.muted=true;video.preload='auto';video.style.cssText='position:fixed;left:0;top:0;width:128px;height:96px';document.body.append(video);
          await new Promise((resolve,reject)=>{let loaded=false,presented=false;const done=()=>{if(loaded&&presented)resolve();};video.requestVideoFrameCallback(()=>{presented=true;done();});video.onloadeddata=()=>{loaded=true;done();};video.onerror=()=>reject(new Error('Video cannot be decoded'));video.src=original;video.load();});
          video.pause();Object.assign(result,{width:video.videoWidth,height:video.videoHeight,duration:video.duration});
          if(audioTools)result.streams=await(await import(audioTools)).inspectAudioOriginal(original,signal);
          source=video;
        }else{
          if(mime==='image/svg+xml'||mime==='image/gif'){
            const bytes=await readOriginal(original,signal),tools=await import(imageTools);
            if(mime==='image/svg+xml')tools.validateStaticSvg(bytes);
            else url=URL.createObjectURL(await tools.staticGifBlob(bytes,signal));
          }
          image=new Image();image.src=url??original;await image.decode();Object.assign(result,{width:image.naturalWidth,height:image.naturalHeight,...(mime==='image/gif'?{presentation:thumbnail?'static-first-frame':'mh-time'}:{})});source=image;
        }
        if(thumbnail&&kind!=='audio'){
          const canvas=document.createElement('canvas');
          const sourceShape=thumbnailFit==='source'&&source, scale=sourceShape?Math.min(256/result.width,192/result.height):1;
          canvas.width=sourceShape?Math.max(1,Math.round(result.width*scale)):256;canvas.height=sourceShape?Math.max(1,Math.round(result.height*scale)):192;const context=canvas.getContext('2d');
          if(!sourceShape)for(let y=0;y<192;y+=16)for(let x=0;x<256;x+=16){context.fillStyle=(x/16+y/16)%2?'#d1d5db':'#f3f4f6';context.fillRect(x,y,16,16);}
          if(sourceShape){context.drawImage(source,0,0,canvas.width,canvas.height);}
          else if(source){const scale=Math.min(256/result.width,192/result.height),width=result.width*scale,height=result.height*scale;context.drawImage(source,(256-width)/2,(192-height)/2,width,height);}
          else{context.fillStyle='#111827';context.font='64px "mh-library-preview"';context.textAlign='center';context.fillText('Aa',128,120);}
          result.thumbnail=canvas.toDataURL('image/png').split(',')[1];
        }
        return result;
      })();
      try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Asset inspection timed out')),15000);})]);}
      finally{clearTimeout(timer);if(image)image.src='';if(video){video.pause();video.removeAttribute('src');video.load();video.remove();}if(face)document.fonts.delete(face);if(url)URL.revokeObjectURL(url);}

}

export async function validateOriginal({source,kind,mime,imageTools,audioTools}) {
  const signal=AbortSignal.timeout(10000);
  let timer, image, video;
  try {
    const work = (async () => {
      if (kind === 'audio' || kind === 'font' || mime === 'image/svg+xml') {
        const bytes = await readOriginal(source,signal);
        if (kind === 'audio') return (await import(audioTools)).decodeAudioOriginal(bytes,0,signal);
        if (kind === 'font') return new FontFace('mh-original-check',bytes).load();
        (await import(imageTools)).validateStaticSvg(bytes);
      }
      signal.throwIfAborted();
      if (kind === 'video') return new Promise((resolve, reject) => {
        video = document.createElement('video'); video.muted = true; video.preload = 'auto';
        video.onloadeddata = () => video.videoWidth > 0 ? resolve() : reject(new Error('Original has no video frames'));
        video.onerror = () => reject(new Error('Video original cannot be decoded'));
        video.src = source; video.load();
      });
      image = new Image(); image.src = source;
      return image.decode();
    })();
    await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Original decoding timed out')), 10000); })]);
  } finally {
    clearTimeout(timer);
    if (image) image.src = '';
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
  }
  return true;
}
