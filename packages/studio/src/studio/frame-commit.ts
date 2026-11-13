/** Internal control completion: a transport seek succeeds only after this view
 * presents the requested saved frame. No author-facing polling contract. */
export interface FrameCommit {
  buildId:string; generation:string; revision:number; time:number; draft?:boolean;
}
export interface FrameCommitState extends FrameCommit {
  displayed?:FrameCommit; playing?:boolean; locked?:boolean; sourceCurrent?:boolean; error?:string;
}
export function isFrameNavigation(operation:{type:string;operation?:{type:string}}) {
  return (operation.type==='playback'||operation.type==='timeline') &&
    (operation.operation?.type==='seek'||operation.type==='timeline'&&operation.operation?.type==='step');
}
export function waitForFrameCommit(target:FrameCommit,expiresAt:number) {
  let settled=false,resolve!:()=>void,reject!:(error:Error)=>void;
  const promise=new Promise<void>((yes,no)=>{resolve=yes;reject=no;});
  const finish=(error?:string)=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(new Error(error));else resolve();};
  // Leave the existing report loop enough time to deliver a terminal receipt.
  const timer=setTimeout(()=>finish('Seek frame preparation timed out; inspect before retrying'),Math.max(0,expiresAt-Date.now()-600));
  const matches=(frame:FrameCommit)=>frame.buildId===target.buildId&&frame.generation===target.generation&&frame.revision===target.revision&&frame.time===target.time;
  return {promise,cancel:(message='Seek was cancelled or replaced')=>finish(message),
    update(current:FrameCommitState){
      if(settled)return;
      if(Date.now()>=expiresAt)return finish('Studio command expired');
      if(!matches(current)||current.playing)return finish('Seek was replaced or project changed before its frame was displayed');
      if(current.locked||current.sourceCurrent===false)return finish('Project is not available for the requested seek');
      if(current.displayed&&!current.displayed.draft&&matches(current.displayed))return finish();
      if(current.error)finish(current.error);
    },
  };
}
