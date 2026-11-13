export type MonitorState =
 | {phase:'normal'} | {phase:'empty'}
 | {phase:'loading';message:string}
 | {phase:'error';message:string};

/** Frame lag within one scene never changes the monitor's presentation state. */
export function monitorState({hasFrame,preparing=false,error,disconnected=false,active=true}: {
 hasFrame:boolean;preparing?:boolean;error?:string;disconnected?:boolean;active?:boolean;
}):MonitorState {
 if(disconnected)return {phase:'error',message:error||'工程连接已断开'};
 if(error)return {phase:'error',message:error};
 if(active&&(preparing||!hasFrame))return {phase:'loading',message:'正在准备预览…'};
 return {phase:hasFrame?'normal':'empty'};
}
