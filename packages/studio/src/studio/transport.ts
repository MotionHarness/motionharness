import type {KeyframeReference} from '@motionharness/core/composition-keyframes';
export class StudioRequestError extends Error {
 constructor(message:string,readonly status:number,readonly errorCode?:string,readonly retryCommand?:string){super(message);this.name='StudioRequestError';}
 get conflict(){return this.status===409&&/changed|conflict|stale|版本|冲突/i.test(this.message);}
}
export interface ProjectFailure {error?:string;errorCode?:string;retryCommand?:string}
export function projectFailure(error:unknown):ProjectFailure {
 return {error:String(error),errorCode:error instanceof StudioRequestError?error.errorCode:undefined,
  retryCommand:error instanceof StudioRequestError?error.retryCommand:undefined};
}
export function responseError(data:unknown,status:number,fallback=`Request failed: ${status}`){
 const body=data as {error?:unknown;code?:unknown;errorCode?:unknown;retry?:unknown}|null;
 const code=body?.errorCode??body?.code;
 return new StudioRequestError(String(body?.error??fallback),status,typeof code==='string'?code:undefined,
  code==='studio_local_network_denied'&&typeof body?.retry==='string'?body.retry:undefined);
}
export interface StudioSaveState {readonly pending:number;readonly phase:'idle'|'saving'|'saved'|'error'|'conflict';readonly error?:string;readonly savedRevision?:number}
export interface StudioRequestOptions {signal?:AbortSignal;keepalive?:boolean}
export type StudioRequest = <T>(path:string,body?:unknown,options?:StudioRequestOptions)=>Promise<T>;
const writes=new Set(['rename','instance/rename','camera','audio','audio/config','time-remap','time-remap/stretch','time-remap/retime','markers','batch','edit','settings','timing','list','stagger','table','sequence','reset','effects','geometry','library','bake','undo','redo','history/seek','document/reload','migrate','assets/import','assets/replace','assets/library-replace','assets/device/use','component/action','component/control','keyframes/selection','keyframe/set','keyframe/edit','keyframe/remove','keyframe/loop']);
const originalUploads=new Set(['assets/import','assets/replace','assets/library-replace']);
/** One transport per mounted Studio. Polling/preferences never change save status.
 * Requests are never retried: a lost response may follow a successful commit. */
export function createStudioTransport(base:string,fetcher:typeof fetch=fetch,origin:'studio'|'agent'='studio'){
 const closed=new AbortController();
 const transport=createOperationTransport(async<T>(path:string,body?:unknown,options?:StudioRequestOptions)=>{
  // Encoder discovery runs bounded subprocess probes, unlike a status read.
  const polling=(body===undefined&&path!=='exports/capabilities')||['studio/report','studio/attach'].includes(path);
  // A cold native preview can delay status reads beyond ten seconds on
  // Windows. Keep the caller's cancellation signal while allowing it to finish.
  const input:Record<string,unknown>|undefined=body===undefined?undefined:{...body as object,origin};
  let init:RequestInit;
  if(input&&originalUploads.has(path)&&input.file instanceof Blob){
   const {file,...metadata}=input;
   const form=new FormData();
   form.append('metadata',JSON.stringify(metadata));
   form.append('file',file);
   const signal=AbortSignal.any([closed.signal,...(options?.signal?[options.signal]:[])]);
   init={...options,signal,method:'POST',body:form};
  }else{
   const signal=AbortSignal.any([...(options?.signal?[options.signal]:[]),AbortSignal.timeout(polling?30000:180000)]);
   init=input?{...options,signal,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}:{...options,signal};
  }
  const response=await fetcher(`${base}/${path}`,init);
  let data:unknown;try{data=await response.json();}catch{throw new StudioRequestError('Studio response was not readable; inspect current work before retrying',response.status);}
  if(!response.ok)throw responseError(data,response.status);
  return data as T;
 });
 return {...transport,close(){transport.close();closed.abort();}};
}
/** Save tracking and queued request preparation are independent of HTTP. */
export function createOperationTransport(send:StudioRequest){
 let snapshot:StudioSaveState=Object.freeze({pending:0,phase:'idle'}),failure:Error|undefined,savedRevision:number|undefined,closed=false;
 const pending=new Set<Promise<unknown>>(),listeners=new Set<()=>void>();
 const notify=()=>{snapshot=Object.freeze({pending:pending.size,phase:failure?(failure instanceof StudioRequestError&&failure.conflict?'conflict':'error'):pending.size?'saving':savedRevision===undefined?'idle':'saved',error:failure?.message,savedRevision});for(const listener of listeners)try{listener();}catch{}};
 const request=async<T>(path:string,body?:unknown,options?:StudioRequestOptions):Promise<T>=>{
  if(closed)throw new Error('Studio connection is closed');
  if(!path||path.startsWith('/')||path.includes('..')||path.includes('://'))throw new Error('Invalid Studio route');
  const editing=body!==undefined&&writes.has(path.split('?')[0]);
  if(editing&&!pending.size)failure=undefined;
  // Defer execution so the promise is registered before even an immediate response.
  const work=Promise.resolve().then(async()=>{
   const prepared=typeof body==='function'?await body():body;
   return send<T>(path,prepared,options);
  });
  if(editing){pending.add(work);notify();}
  try{const result=await work;if(editing){const revision=(result as any)?.document?.revision??(result as any)?.state?.document?.revision;if(Number.isSafeInteger(revision))savedRevision=Math.max(savedRevision??-1,revision);}return result;}
  catch(error){if(editing)failure=error instanceof Error?error:new Error(String(error));throw error;}
  finally{if(editing){pending.delete(work);notify();}}
 };
 return {request,
  /** Local preparation is part of a save even before its HTTP write starts. */
  async track<T>(work:Promise<T>):Promise<T>{
   if(!pending.size)failure=undefined;
   pending.add(work);notify();
   try{return await work;}
   catch(error){failure=error instanceof Error?error:new Error(String(error));throw error;}
   finally{pending.delete(work);notify();}
  },read:()=>snapshot,subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
  async flush(){while(pending.size)await Promise.allSettled([...pending]);if(failure)throw failure;},
  async settle(){while(pending.size)await Promise.allSettled([...pending]);},
  acknowledgeFailure(){failure=undefined;notify();},
  close(){closed=true;listeners.clear();},
 };
}
export type StudioTransport=Omit<ReturnType<typeof createStudioTransport>,'track'>&{
 /** Optional for embedding hosts whose own save lifecycle includes preparation. */
 track?<T>(work:Promise<T>):Promise<T>;
};
export interface StudioVersion {document:{revision:number};buildId:string;keyframeOccurrences?:readonly KeyframeReference[]}
/** Queue local commits without retrying requests. Only revisions acknowledged by
 * this queue may advance an implicit version; gestures retain explicit versions. */
export function createStudioCommands<S extends StudioVersion>({transport,read,publish,locked,beforePublish}:{transport:StudioTransport;read:()=>S;publish:(state:S)=>Promise<void>;locked:()=>boolean;beforePublish?(state:S,edit:{route:string;body:Record<string,unknown>;keyframeOccurrences?:readonly KeyframeReference[]}):void}){
 let tail:Promise<unknown>=Promise.resolve(),queued=0;
 const advances=new Map<string,string>();
 const version=(state:StudioVersion)=>`${state.buildId}:${state.document.revision}`;
 return {
  async mutate(route:string,change:Record<string,unknown>){
   if(locked())throw new Error('Studio editing is locked');
   const state=read(),captured=version(state),behind=queued>0;
   const input:Record<string,unknown>={...change,expectedRevision:change.expectedRevision??state.document.revision,expectedBuildId:change.expectedBuildId??state.buildId};
   const file=originalUploads.has(route)&&input.file instanceof Blob?input.file:undefined;
   if(file)delete input.file;
   const body=structuredClone(input);
   if(file)body.file=file; // File data is immutable and can be sent directly.
   const explicit=change.expectedRevision!==undefined||change.expectedBuildId!==undefined;
   // A gesture usually captures the current version explicitly. If that
   // captured version was current when it was queued, it is still safe to
   // rebase it over earlier local writes. A genuinely stale gesture keeps its
   // original guard so the host can reject it instead of hiding an external
   // edit behind the local queue.
   const explicitAtCapture=!explicit||body.expectedBuildId===state.buildId&&body.expectedRevision===state.document.revision;
   if(!behind)advances.clear();
   const previous=behind?tail:Promise.resolve();queued++;
   let submitted=captured;
   const work=(async()=>{
    const result=await transport.request<S>(route,async()=>{
     await previous;
     if(locked())throw new Error('Studio editing is locked');
     if(behind&&explicitAtCapture){
      const current=read();let reachable=captured;
      const visited=new Set<string>();
      while(advances.has(reachable)&&!visited.has(reachable)){visited.add(reachable);reachable=advances.get(reachable)!;}
      if(reachable!==version(current)||current.buildId!==state.buildId)throw new StudioRequestError('Document changed outside these Studio edits; inspect before applying the next edit',409);
      body.expectedRevision=current.document.revision;
     }
     submitted=`${body.expectedBuildId}:${body.expectedRevision}`;
     return body;
    });
    beforePublish?.(result,{route,body,keyframeOccurrences:result.keyframeOccurrences});await publish(result);
    advances.set(submitted,version(result));return result;
   })();
   tail=work;void work.catch(()=>{});
   try{return await work;}finally{queued--;if(!queued)advances.clear();}
  },
  async batch(operations:readonly unknown[],version?:{expectedRevision:number;expectedBuildId:string}){
   return this.mutate('batch',{operations,...version});
  },
 };
}
