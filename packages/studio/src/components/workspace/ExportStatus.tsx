import type {StudioExport} from '../../studio/ExportDialog.js';
import {exportPhases} from '../../studio/export-phases.js';
import {useStudioI18n} from '../../lib/i18n.js';

export const exportVersionNotice='本次导出使用开始时的版本，可继续编辑；后续修改不会包含在本次导出中。';
export function exportInitiator(task:StudioExport){
 return task.initiator?.kind??(task.owner?.startsWith('cli-')?'cli':'user');
}
/** Shared by Standard and Pro; job activity never disables the editor. */
export function ExportStatus({task,open}:{task?:StudioExport|null;open():void}){
 const {text}=useStudioI18n();
 if(!task||task.previewOnly)return null;
 const origin=exportInitiator(task),label=text(origin==='agent'?'Agent 导出':origin==='cli'?'命令行导出':'用户导出');
 const progress=task.progress,percent=task.phase==='rendering'&&progress&&progress.total>0?Math.min(99,Math.max(0,Math.floor(progress.completed/progress.total*100))):undefined;
 const phase=text(exportPhases[task.phase]??task.phase);
 const detail=task.locked?text(exportVersionNotice):task.error?text(task.error):phase;
 return <button type="button" className="studio-topbar-export" data-telemetry-id="export.status" data-active={task.locked||undefined} data-phase={task.phase}
   onClick={open} title={`${label} · ${phase}\n${detail}`} aria-label={`${label} · ${phase}${percent===undefined?'':` · ${percent}%`} · ${detail}`}>
   <span>{label}{task.initiator?.name&&<> · {task.initiator.name}</>} · {percent===undefined?phase:`${percent}%`}</span>
   {task.locked&&<small>{text('可继续编辑，后续修改不计入本次导出')}</small>}
   {task.locked&&<i className="studio-export-line" role="progressbar" aria-label={`${label} · ${phase}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} data-indeterminate={percent===undefined||undefined}><b style={percent===undefined?undefined:{width:`${percent}%`}}/></i>}
 </button>;
}
