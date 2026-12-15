import type { CompositionSchema } from '@motionharness/sdk';
import { compositionInstanceNames, compositionInstanceOwners, type CompositionDocument } from '@motionharness/core/composition';
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@motionharness/ui/dropdown-menu';
import { PointerMenu } from '../common/PointerMenu.js';
import { useStudioI18n } from '../../lib/i18n.js';
import { useStudioFeatures } from '../../studio/studio-features.js';
import type { CanvasMenuTarget } from '../../studio/canvas-menu.js';
import { deleteSelectedInstances } from '../../studio/delete-selection.js';
import { duplicateSelectedInstances } from '../../studio/duplicate-selection.js';

export function CanvasContextMenu({target,close,document,schema,select,reveal,duplicate,remove,fit,scale,reset,annotate}:{
  target?: { x: number; y: number } & Partial<Pick<CanvasMenuTarget, 'hits' | 'selection'>>;
  close(): void;
  document?: CompositionDocument;
  schema?: CompositionSchema;
  select?(id:string): void;
  reveal?(id:string): void;
  duplicate?(ids:readonly string[]): void;
  remove?(ids:readonly string[]): void;
  fit?(): void;
  scale?(value:number): void;
  reset?(): void;
  annotate?():void;
}) {
  const {text}=useStudioI18n(),comments=Boolean(useStudioFeatures().comments);
  if (!target) return null;
  const hits=target.hits??[],selection=target.selection??[];
  const names=document&&schema?compositionInstanceNames(document,schema):undefined,primary=document&&schema?hits[0]:undefined;
  const parent=primary&&document&&schema?compositionInstanceOwners(document,schema).get(primary):undefined;
  const canRun=(operation:typeof deleteSelectedInstances)=>{
    if(!document||!schema)return false;
    try { return operation(document,schema,selection).length>0; } catch { return false; }
  };
  const run=(action:()=>void)=>{close();action();};
  return <PointerMenu point={target} close={close}>
    {annotate&&<><DropdownMenuItem data-telemetry-id="markers.canvas.add" onSelect={()=>run(annotate)}>{text(comments?'添加评论':'添加 AI 标记')}</DropdownMenuItem><DropdownMenuSeparator/></>}
    {primary&&<>
      <DropdownMenuLabel>{names?.get(primary)??primary}</DropdownMenuLabel>
      {select&&<DropdownMenuItem data-telemetry-id="canvas.menu.select" onSelect={()=>run(()=>select(primary))}>{text('选择此对象')}</DropdownMenuItem>}
      {select&&parent&&<DropdownMenuItem data-telemetry-id="canvas.menu.parent" onSelect={()=>run(()=>select(parent))}>{text('选择父组')}</DropdownMenuItem>}
      {select&&hits.length>1&&<DropdownMenuSub><DropdownMenuSubTrigger data-telemetry-id="canvas.menu.overlap">{text('选择重叠对象')}</DropdownMenuSubTrigger><DropdownMenuSubContent>
        {hits.map(id=><DropdownMenuItem data-telemetry-id="canvas.menu.overlap-item" key={id} onSelect={()=>run(()=>select(id))}>{names?.get(id)??id}</DropdownMenuItem>)}
      </DropdownMenuSubContent></DropdownMenuSub>}
      {reveal&&<DropdownMenuItem data-telemetry-id="canvas.menu.timeline" onSelect={()=>run(()=>reveal(primary))}>{text('定位到时间线')}</DropdownMenuItem>}
      {duplicate&&canRun(duplicateSelectedInstances)&&<DropdownMenuItem data-telemetry-id="canvas.menu.duplicate" onSelect={()=>run(()=>duplicate(selection))}>{text('复制')}</DropdownMenuItem>}
      {remove&&canRun(deleteSelectedInstances)&&<DropdownMenuItem data-telemetry-id="canvas.menu.delete" onSelect={()=>run(()=>remove(selection))}>{text('删除选中内容')}</DropdownMenuItem>}
      {(fit||scale||reset)&&<DropdownMenuSeparator/>}
    </>}
    {fit&&<DropdownMenuItem data-telemetry-id="canvas.menu.fit" onSelect={()=>run(fit)}>{text('适合窗口')}</DropdownMenuItem>}
    {scale&&[.5,1,2].map(value=><DropdownMenuItem data-telemetry-id="canvas.menu.zoom" key={value} onSelect={()=>run(()=>scale(value))}>{value*100}%</DropdownMenuItem>)}
    {reset&&<DropdownMenuItem data-telemetry-id="canvas.menu.reset" onSelect={()=>run(reset)}>{text('重置视野')}</DropdownMenuItem>}
  </PointerMenu>;
}
