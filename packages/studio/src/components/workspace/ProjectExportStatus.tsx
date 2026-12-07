import {ProgressRail} from '@motionharness/ui/progress-rail';
import {useStudioI18n} from '../../lib/i18n.js';

export function ProjectExportStatus({active}:{active:boolean}){
 const {text}=useStudioI18n();
 if(!active)return null;
 const label=text('正在导出工程…');
 return <div className="studio-topbar-export studio-project-export-status" data-telemetry-id="project.export-status" role="status" aria-label={label} title={label}>
  <span>{label}</span>
  <ProgressRail className="studio-export-line" variant="striped" size="hairline" label={label}/>
 </div>;
}
