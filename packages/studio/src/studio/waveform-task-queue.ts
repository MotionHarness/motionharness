export type WaveformPriority='background'|'visible'|'interaction';
const scores:Record<WaveformPriority,number>={background:0,visible:1,interaction:2};
export interface WaveformTask<T>{promise:Promise<T>;setPriority(priority:WaveformPriority):void}
type Job={priority:WaveformPriority;sequence:number;controller:AbortController;started:boolean;finish(failure?:{error:unknown}):void;run():void};

/** Bounded project work. Losing a row subscriber never cancels a task; project
 * close, replacement and deadlines do. Every exit releases its queue slot. */
export function createWaveformTaskQueue({concurrency=2,timeoutMs=30_000}:{concurrency?:number;timeoutMs?:number}={}){
 const jobs=new Set<Job>();let active=0,serial=0,closed=false;
 const pump=()=>{
  if(closed)return;
  const queued=[...jobs].filter(job=>!job.started).sort((a,b)=>scores[b.priority]-scores[a.priority]||a.sequence-b.sequence);
  for(const job of queued){if(active>=concurrency)break;job.started=true;active++;job.run();}
 };
 return {
  schedule<T>(run:(signal:AbortSignal)=>Promise<T>,parent:AbortSignal,priority:WaveformPriority):WaveformTask<T>{
   const controller=new AbortController();let resolve!:(value:T)=>void,reject!:(reason:unknown)=>void,timer:ReturnType<typeof setTimeout>|undefined,settled=false;
   const promise=new Promise<T>((ok,fail)=>{resolve=ok;reject=fail;});
   const abort=()=>{controller.abort(parent.reason);job.finish({error:parent.reason??new DOMException('Waveform cancelled','AbortError')});};
   const job:Job={priority,sequence:++serial,controller,started:false,
    finish(failure){if(settled)return;settled=true;clearTimeout(timer);parent.removeEventListener('abort',abort);jobs.delete(job);if(job.started)active--;if(failure)reject(failure.error);pump();},
    run(){
     timer=setTimeout(()=>{const error=new DOMException('Waveform computation timed out','TimeoutError');controller.abort(error);job.finish({error});},timeoutMs);
     void Promise.resolve().then(()=>{controller.signal.throwIfAborted();return run(controller.signal);}).then(value=>{if(settled)return;resolve(value);job.finish();},error=>job.finish({error}));
    },
   };
   jobs.add(job);parent.addEventListener('abort',abort,{once:true});
   if(parent.aborted)abort();else if(closed){controller.abort();job.finish({error:new DOMException('Waveform queue closed','AbortError')});}else pump();
   return {promise,setPriority(next){if(next!==job.priority){job.priority=next;pump();}}};
  },
  dispose(){if(closed)return;closed=true;for(const job of [...jobs]){const error=new DOMException('Waveform queue closed','AbortError');job.controller.abort(error);job.finish({error});}},
 };
}
