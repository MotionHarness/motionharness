import type {ProjectFailure} from './transport.js';

export type MonitorProblem =
 | {kind:'connection';failure:ProjectFailure}
 | {kind:'source';diagnostic:string;showingPrevious?:boolean}
 | {kind:'preview'|'startup';diagnostic:string};

export type MonitorState =
 | {phase:'normal'} | {phase:'empty'}
 | {phase:'loading';message:string}
 | {phase:'error';problem:MonitorProblem;hasPicture:boolean};

/** Frame lag within one scene never changes the monitor's presentation state. */
export function monitorState({hasFrame,preparing=false,connection,sourceError,previewError,startupError,showingPrevious=false,active=true}: {
 hasFrame:boolean;preparing?:boolean;connection?:ProjectFailure;sourceError?:string;previewError?:string;
 startupError?:string;showingPrevious?:boolean;active?:boolean;
}):MonitorState {
 if(connection)return {phase:'error',problem:{kind:'connection',failure:connection},hasPicture:hasFrame||showingPrevious};
 if(startupError)return {phase:'error',problem:{kind:'startup',diagnostic:startupError},hasPicture:false};
 if(sourceError)return {phase:'error',problem:{kind:'source',diagnostic:sourceError,showingPrevious},hasPicture:hasFrame||showingPrevious};
 if(previewError)return {phase:'error',problem:{kind:'preview',diagnostic:previewError},hasPicture:hasFrame||showingPrevious};
 if(active&&(preparing||!hasFrame))return {phase:'loading',message:preparing?'正在更新预览…':'正在准备预览…'};
 return {phase:hasFrame?'normal':'empty'};
}
