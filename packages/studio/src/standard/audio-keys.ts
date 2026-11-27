/** Dependency-free so native tests can derive the same keys as Studio. */

export function standardAudioKey(audio:readonly unknown[]):string {
  return JSON.stringify(audio,(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value);
}

/** 53-bit string hash (cyrb53). Keys only find a remembered display row, so a
 * collision can at worst place one clip on another clip's former row. */
function hash(text:string):string {
  let a=0xdeadbeef,b=0x41c6ce57;
  for(let index=0;index<text.length;index++){const code=text.charCodeAt(index);a=Math.imul(a^code,2654435761);b=Math.imul(b^code,1597334677);}
  a=Math.imul(a^(a>>>16),2246822507)^Math.imul(b^(b>>>13),3266489909);
  b=Math.imul(b^(b>>>16),2246822507)^Math.imul(a^(a>>>13),3266489909);
  return (4294967296*(2097151&b)+(a>>>0)).toString(16).padStart(14,'0');
}

/** References have no identity in `mh.json`. A clip is keyed by its complete
 * content (identical references are numbered in list order) and by its
 * original and stream, so an edited reference can still find its row. */
export function standardAudioEntries(audio:readonly unknown[]):{key:string;source:string}[]{
  const seen=new Map<string,number>();
  return audio.map(track=>{
    const content=hash(standardAudioKey([track])),count=seen.get(content)??0;seen.set(content,count+1);
    const {src,stream}=(track??{}) as {src?:unknown;stream?:unknown};
    return {key:`${content}#${count}`,source:hash(JSON.stringify([src,stream??0]))};
  });
}
