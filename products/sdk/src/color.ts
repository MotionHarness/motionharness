/** Portable, context-free CSS color subset. Contextual CSS values are rejected. */
export function colorChannels(input:string):readonly [number,number,number,number] {
  if(typeof input!=='string')throw new Error('Color must be a string');
  let value=input.trim().toLowerCase();
  value=({transparent:'#00000000',black:'#000000',white:'#ffffff'} as Record<string,string>)[value]??value;
  const hex=/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.exec(value);
  if(hex){let digits=hex[1];if(digits.length<5)digits=[...digits].map(c=>c+c).join('');if(digits.length===6)digits+='ff';return [0,2,4,6].map(i=>parseInt(digits.slice(i,i+2),16)) as unknown as readonly [number,number,number,number];}
  const rgb=/^rgba?\((.*)\)$/.exec(value);
  if(rgb){
    const parts=rgb[1].trim().split(/\s*[,/]\s*|\s+/).filter(Boolean);
    if(parts.length===3||parts.length===4){
      const channels=parts.map((part,index)=>{
        if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)%?$/.test(part))return NaN;
        const number=parseFloat(part),channel=part.endsWith('%')?number/100*255:index===3?number*255:number;
        return Math.round(Math.max(0,Math.min(255,channel)));
      });
      if(channels.every(Number.isFinite))return [channels[0],channels[1],channels[2],channels[3]??255];
    }
  }
  throw new Error(`Unsupported color ${JSON.stringify(input)}; use #RGB, #RGBA, #RRGGBB, #RRGGBBAA or rgb()/rgba()`);
}
export function normalizeColor(value:string):string {return '#'+colorChannels(value).map(v=>v.toString(16).padStart(2,'0')).join('');}
/** Interpolate encoded sRGB with premultiplied alpha. */
export function interpolateColor(left:string,right:string,amount:number):string {
  const a=colorChannels(left),b=colorChannels(right),alpha=a[3]+(b[3]-a[3])*amount;
  const channels=[0,1,2].map(i=>alpha>0?(a[i]*a[3]*(1-amount)+b[i]*b[3]*amount)/alpha:0);
  return '#'+[...channels,alpha].map(v=>Math.round(Math.max(0,Math.min(255,v))).toString(16).padStart(2,'0')).join('');
}
