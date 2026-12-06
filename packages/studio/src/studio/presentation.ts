import type {StudioSaveState} from './transport.js';
import type {DisplayedFrame} from './CompositionPreview.js';
/** A successful write is not a successful preview. Keep both receipts explicit. */
export function studioPresentation(options:{save:StudioSaveState;documentConflict?:{message:string};sourceCurrent?:boolean;preparing?:boolean;sourceError?:string;frameError?:string;locked:boolean;draft?:boolean;displayed?:DisplayedFrame;requested?:{generation:string;revision:number};target:{buildId:string;generation:string;revision:number;time:number}}){
 const {save,displayed,target}=options;
 const savePhase=options.documentConflict?'conflict':save.phase;
 const saveLabel=options.draft&&!save.pending?'未保存':savePhase==='saving'?'保存中…':savePhase==='conflict'?'保存冲突':savePhase==='error'?'保存失败':'已保存';
 const previewPhase=options.locked?'paused':options.frameError?'error':options.draft?'draft':options.preparing?'preparing':options.sourceCurrent===false?'source-stale':(save.savedRevision??-1)>target.revision||options.requested&&(options.requested.generation!==target.generation||options.requested.revision>target.revision)?'pending':!displayed||displayed.draft||displayed.buildId!==target.buildId||displayed.generation!==target.generation||displayed.revision!==target.revision||displayed.time!==target.time?'pending':'ready';
 const previewLabel={paused:'已暂停',draft:'临时预览',error:'预览失败',preparing:'准备中', 'source-stale':'预览未更新',pending:'更新中',ready:''}[previewPhase];
 return {savePhase,saveLabel,saveError:options.documentConflict?.message??save.error,previewPhase,previewLabel,previewError:options.frameError??options.sourceError};
}
