import {useProWorkflow} from './pro-workflow-context.js';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {Button} from '@motionharness/ui/button';
import { useState } from 'react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@motionharness/ui/tooltip';
import { useStudioI18n } from '../../lib/i18n.js';

export type StudioProjectType = 'standard' | 'pro';

/** Shows the saved project type; opening the explanation never converts a project. */
export function ProjectTypeInfo({ projectType }: { projectType: StudioProjectType }) {
  const { locale } = useStudioI18n();
  const [open, setOpen] = useState(false);
  const [explanation, setExplanation] = useState<StudioProjectType>(projectType);
  const workflow=useProWorkflow();
  const ready=projectType==='standard'&&Boolean(workflow?.handoff)&&workflow?.pending===0;
  const english = locale === 'en';
  const current = projectType === 'pro' ? 'Pro' : 'Standard';
  const standardUnavailable = projectType === 'pro' && explanation === 'standard';
  return <TooltipProvider><Tooltip open={open} onOpenChange={setOpen}>
    <TooltipTrigger asChild>
      <ButtonGroup variant="segmented" className="studio-mode-switch" data-telemetry-id="topbar.project-type" aria-label={english?'Editor mode':'编辑模式'} tabIndex={0}>
        <Button variant="ghost" data-telemetry-id="mode.standard" aria-pressed={projectType==='standard'} onPointerEnter={()=>setExplanation('standard')} onFocus={()=>setExplanation('standard')} onClick={event=>{event.preventDefault();setExplanation('standard');setOpen(true);}}>{english?'Standard':'标准'}</Button>
        <Button variant="ghost" data-telemetry-id="mode.pro" aria-pressed={projectType==='pro'} data-pro-marking={workflow?.marking||undefined} disabled={workflow?.locked} title={ready?(english?'Open the prepared Pro project':'进入已准备好的 Pro 工程'):(english?'Split content into editable layers':'拆分为可编辑图层')} onPointerEnter={()=>setExplanation('pro')} onFocus={()=>setExplanation('pro')} onClick={event=>{event.preventDefault();setExplanation('pro');if(workflow){setOpen(false);workflow.start();}else setOpen(true);}}>PRO</Button>
      </ButtonGroup>
    </TooltipTrigger>
    <TooltipContent className="studio-project-type-explanation" side="bottom" sideOffset={8} collisionPadding={12}>
      {standardUnavailable ? <>
      <strong>{english ? 'Pro projects cannot return to Standard' : 'Pro 工程无法退回 Standard'}</strong>
      <p>{english ? 'Standard and Pro use different project architectures. A project converted to Pro cannot be changed back to Standard.' : 'Standard 与 Pro 工程架构不同，已转换为 Pro 的工程无法退回 Standard。'}</p>
      <p>{english ? 'The original Standard project is still retained. You can open it separately to continue working in Standard.' : '原 Standard 工程仍然保留，可单独打开，继续在 Standard 中创作。'}</p>
      </> : <>
      <strong>{english ? `Current project: ${current}` : `当前工程：${current}`}</strong>
      <p>{ready ? (english?'Your editable Pro project is ready. Click PRO to continue.':'可编辑的 Pro 工程已准备好，点击 PRO 继续编辑。') : workflow ? english ? (projectType==='pro'?'Click PRO to choose more content to make editable.':'Click PRO to choose content to split into editable layers. Your Agent prepares an editable Pro project.') : (projectType==='pro'?'点击 PRO，选择希望继续开放编辑的内容。':'点击 PRO，选择要拆分的内容，由 Agent 准备可编辑图层。') : projectType === 'pro' ? english
        ? 'To make more objects editable, tell your Agent which objects and properties you need. Extend this Pro project while preserving existing edits and keyframes.'
        : '需要开放更多对象时，请告诉 Agent 要编辑的对象和属性，在当前 Pro 工程中继续扩展，保留已有编辑和关键帧。'
        : english
        ? 'Tell your Agent which objects and properties you want to edit in Pro, such as the closing title’s text, position and timing. The Agent creates a separate Pro project for that scope.'
        : '请告诉 Agent 要在 Pro 中编辑的对象和属性（如结尾标题的文字、位置和出场时间）。Agent 会按需另存为 Pro 工程。'}</p>
      <p>{workflow ? (english?'The Standard original is retained. Continue creation in Pro after the handoff.':'保留原 Standard 工程，完成后在 Pro 工程中继续创作。') : english
        ? 'Other visuals keep their source drawing code. Standard and Pro projects are saved separately; these buttons do not switch or automatically convert the project.'
        : '其余画面沿用原绘制源码。Standard 与 Pro 工程独立保存；这里不会切换或自动转换工程。'}</p>
      </>}
    </TooltipContent>
  </Tooltip></TooltipProvider>;
}
