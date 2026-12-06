/** Copy image bytes, not the invitation URL. PNG is the portable clipboard format. */
async function qrPng(url:string):Promise<Blob>{
 const response=await fetch(url,{credentials:'omit',signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new Error('QR image unavailable');
 const blob=await response.blob();
 if(blob.type==='image/png')return blob;
 if(blob.type!=='image/jpeg')throw new Error('Unsupported QR image');
 const bitmap=await createImageBitmap(blob);
 try{
  const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
  const context=canvas.getContext('2d');if(!context)throw new Error('Image conversion unavailable');
  context.drawImage(bitmap,0,0);
  return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(result=>result?resolve(result):reject(new Error('Image conversion failed')),'image/png'));
 }finally{bitmap.close();}
}
export function copyCommunityQr(url:string):Promise<void>{
 if(typeof ClipboardItem==='undefined'||!navigator.clipboard?.write)return Promise.reject(new Error('Image clipboard unavailable'));
 // Start the write within the click gesture; the item resolves after the image fetch.
 const image=qrPng(url);
 void image.catch(()=>{});
 const item=new ClipboardItem({'image/png':image});
 const written=navigator.clipboard.write([item]);
 // Observe both promises even if clipboard permission is denied before the fetch completes.
 return Promise.all([written,image]).then(()=>undefined);
}
