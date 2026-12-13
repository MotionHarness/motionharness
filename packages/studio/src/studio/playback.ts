export interface PlaybackFailure {readonly operation:'play';readonly time:number;readonly occurredAt:number;readonly message:string}
export interface PlaybackDiagnostics {readonly starting?:true;readonly error?:string;readonly lastFailure?:PlaybackFailure}
function createPlaybackDiagnostics(){
 let lastFailure:PlaybackFailure|undefined,error:string|undefined;
 return {
  fail(cause:unknown,time:number){error=cause instanceof Error?cause.message:String(cause);lastFailure=Object.freeze({operation:'play',time,occurredAt:Date.now(),message:error});},
  started(){error=undefined;},
  read(starting=false):PlaybackDiagnostics{return {...(starting?{starting:true as const}:{}),...(error?{error}:{}),...(lastFailure?{lastFailure}:{})};},
 };
}
export interface PlaybackState extends Partial<PlaybackDiagnostics> {readonly duration:number;readonly time:number;readonly playing:boolean}
export interface PlaybackOptions {duration:number;time?:number;playing?:boolean}
const finite=(...values:number[])=>{if(!values.every(Number.isFinite))throw new Error('Playback values must be finite');};
export function createPlaybackState(options:PlaybackOptions):Readonly<PlaybackState>{
 finite(options.duration,options.time??0);if(options.duration<=0)throw new Error('Playback duration must be positive');
 const playing=options.playing??false;if(typeof playing!=='boolean')throw new Error('Invalid playback flag');
 let time=Math.max(0,Math.min(options.duration,options.time??0));
 if(playing&&time>=options.duration)time=0;
 return Object.freeze({duration:options.duration,time,playing});
}
export function advancePlayback(state:PlaybackState,seconds:number):Readonly<PlaybackState>{
 finite(seconds);if(seconds<0)throw new Error('Playback elapsed time must be nonnegative');
 if(!state.playing||seconds===0)return state;
 const remaining=state.duration-state.time;
 if(seconds<remaining)return createPlaybackState({...state,time:state.time+seconds});
 const span=state.duration;let offset=(seconds-remaining)%span;
 const tolerance=Math.min(span*1e-9,Number.EPSILON*8*Math.max(seconds,remaining,span));
 if(offset<tolerance||span-offset<tolerance)offset=0;
 return createPlaybackState({...state,time:offset});
}
export type PlaybackOperation=
 |{type:'play'}|{type:'pause'}|{type:'seek';time:number}
 |{type:'advance';seconds:number}|{type:'configure';duration:number};
export function applyPlaybackOperation(state:PlaybackState,operation:PlaybackOperation):Readonly<PlaybackState>{
 switch(operation.type){
  case 'play':return createPlaybackState({...state,playing:true});
  case 'pause':return createPlaybackState({...state,playing:false});
  case 'seek':return createPlaybackState({...state,time:operation.time});
  case 'advance':return advancePlayback(state,operation.seconds);
  case 'configure':{
   finite(operation.duration);if(operation.duration<=0)throw new Error('Playback duration must be positive');
   return createPlaybackState({...state,duration:operation.duration});
  }
  default:throw new Error('Unknown playback operation');
 }
}
export interface PlaybackSnapshot {readonly revision:number;readonly view:Readonly<PlaybackState>}
export function createPlaybackController(options:PlaybackOptions,onObserverError?:(error:unknown)=>void){
 const diagnostics=createPlaybackDiagnostics();
 let starting=false;
 let snapshot:PlaybackSnapshot=Object.freeze({revision:0,view:createPlaybackState(options)}),closed=false;const observers=new Set<()=>void>();
 const active=()=>{if(closed)throw new Error('Playback viewing session is closed');};
 const publish=(view:Readonly<PlaybackState>)=>{
   snapshot=Object.freeze({revision:snapshot.revision+1,view:Object.freeze(view)});for(const observer of [...observers])try{observer();}catch(error){try{onObserverError?.(error);}catch{}}
   return snapshot;
 };
 return {
  preparing(){active();starting=true;publish({...snapshot.view,...diagnostics.read(starting)});},
  started(clearFailure=true){active();starting=false;if(clearFailure)diagnostics.started();const {error: _error,starting: _starting,...view}=snapshot.view;publish({...view,...diagnostics.read()});},
  failed(cause:unknown){active();starting=false;diagnostics.fail(cause,snapshot.view.time);const {starting: _starting,...view}=snapshot.view;publish({...view,playing:false,...diagnostics.read()});},
  read(){active();return snapshot;},
  dispatch(operation:PlaybackOperation,expectedRevision=snapshot.revision){
   active();if(expectedRevision!==snapshot.revision)throw new Error('Playback changed; read the current viewing session');
   const next=applyPlaybackOperation(snapshot.view,operation);
   if(operation.type==='play'&&!snapshot.view.playing)starting=true;
   if(operation.type==='pause')starting=false;
   const view={...next,...diagnostics.read(starting)};if(JSON.stringify(view)===JSON.stringify(snapshot.view))return snapshot;
   return publish(view);
  },
  subscribe(observer:()=>void){active();observers.add(observer);return()=>{observers.delete(observer);};},
  dispose(){closed=true;observers.clear();},
 };
}
