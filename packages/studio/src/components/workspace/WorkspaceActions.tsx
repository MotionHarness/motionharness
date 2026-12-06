import {Popover,PopoverTrigger,PopoverContent} from '@motionharness/ui/popover';
import {StudioDiagnosticNotice} from './DiagnosticNotice.js';
import {Download,Redo2,Undo2} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {useStudioI18n} from '../../lib/i18n.js';
import type {StudioSaveState} from '../../studio/transport.js';
import {shortcutAria,useStudioShortcutBindings} from '../../studio/shortcut-bindings.js';

/** The editor supplies availability and actions; the same controls appear in both project types. */
export function WorkspaceActions({undo,redo,openExport,exportLabel='导出',exportHidden=false}:{
 undo?:()=>void;redo?:()=>void;openExport?:()=>void;exportLabel?:'导出'|'导出视频';
 /** The product has no export at all, so the button is omitted rather than disabled. */
 exportHidden?:boolean;
}){
 const {text}=useStudioI18n();
 const shortcuts=useStudioShortcutBindings();
 return <>
  <Button data-telemetry-id="toolbar.undo" variant="ghost" size="icon" aria-label={text('撤销')} aria-keyshortcuts={shortcutAria('undo',shortcuts)} title={text('撤销')} disabled={!undo} onClick={undo}><Undo2/><span className="studio-action-label">{text('撤销')}</span></Button>
  <Button data-telemetry-id="toolbar.redo" variant="ghost" size="icon" aria-label={text('重做')} aria-keyshortcuts={shortcutAria('redo',shortcuts)} title={text('重做')} disabled={!redo} onClick={redo}><Redo2/><span className="studio-action-label">{text('重做')}</span></Button>
  {!exportHidden&&<Button data-telemetry-id="toolbar.export" data-quick-start-anchor="export" aria-label={text(exportLabel)} title={text(exportLabel)} disabled={!openExport} onClick={openExport}><Download/><span className="studio-action-label">{text('导出')}</span></Button>}
 </>;
}

export function SaveIndicator({label,tone,phase,detail}:{detail?:string;label:string;tone:'ok'|'busy'|'warn';phase:StudioSaveState['phase']}){
 const {text}=useStudioI18n();
 const marker=<><i aria-hidden="true"/><span className="studio-save-label">{label}</span>{tone==='ok'&&<span className="studio-save-check" aria-hidden="true">✓</span>}</>;
 const attrs={className:'studio-save-status','data-tone':tone,'data-save-phase':phase,'data-save-complete':tone==='ok'||undefined};
 if(phase==='conflict'||phase==='error')return <Popover>
  <PopoverTrigger asChild><button type="button" {...attrs} aria-label={label} title={label} data-telemetry-id="studio.save.feedback">{marker}</button></PopoverTrigger>
  <PopoverContent align="start" className="studio-save-feedback">
   <StudioDiagnosticNotice title={label} diagnostic={detail}
    advice={text(phase==='conflict'?'保存前请先核对本机工程和界面里的修改，避免覆盖较新的版本。':'请检查工程目录是否可写，并确认上一次修改是否保存成功，再继续编辑。')}/>
  </PopoverContent>
 </Popover>;
 return <span role="status" aria-label={text('保存状态')} title={detail??label} {...attrs}>{marker}</span>;
}
