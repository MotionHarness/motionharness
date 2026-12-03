/** Listening is a habit of this browser and its speakers, shared by Standard and
 * Pro: one stored mute and monitor volume. Authored mute/volume stay in the document. */
const key='mh.studio.monitor';
type Stored={muted?:boolean;volumeDb?:number};
const MIN_DB=-60,MAX_DB=12;

function read():Stored{
 try{
  const value:unknown=JSON.parse(localStorage.getItem(key)??'null');
  if(!value||typeof value!=='object'||Array.isArray(value))return {};
  const {muted,volumeDb}=value as Record<string,unknown>;
  return {
   ...(typeof muted==='boolean'?{muted}:{}),
   ...(typeof volumeDb==='number'&&Number.isFinite(volumeDb)?{volumeDb:Math.min(MAX_DB,Math.max(MIN_DB,volumeDb))}:{}),
  };
 }catch{return {};}
}
function write(patch:Stored){
 try{localStorage.setItem(key,JSON.stringify({...read(),...patch}));}catch{/* Storage is optional. */}
}

export const readMonitorMuted=()=>read().muted===true;
export const writeMonitorMuted=(muted:boolean)=>write({muted});
export const writeMonitorVolume=(volumeDb:number)=>{if(Number.isFinite(volumeDb))write({volumeDb:Math.min(MAX_DB,Math.max(MIN_DB,volumeDb))});};

/** Applies the remembered monitor volume to a newly created player. */
export function restoreMonitorVolume(player:{setMonitorVolume(db:number):void}){
 const {volumeDb}=read();
 if(volumeDb!==undefined)try{player.setMonitorVolume(volumeDb);}catch{/* Keep the player's default. */}
}
