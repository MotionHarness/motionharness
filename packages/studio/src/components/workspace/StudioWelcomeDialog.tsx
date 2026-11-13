import {useRef,useState} from 'react';
import {Check,Clock3,Copy,Download,ListChecks} from 'lucide-react';
import {Annotation,CornerFrame} from '@motionharness/ui/decoration';
import {Button} from '@motionharness/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogTitle} from '@motionharness/ui/dialog';
import {useStudioI18n} from '../../lib/i18n.js';

export function StudioWelcomeDialog({acknowledge}:{acknowledge():Promise<void>}){
 const {text}=useStudioI18n();
 const title=useRef<HTMLHeadingElement>(null);
 const [status,setStatus]=useState<'open'|'saving'|'failed'|'closed'>('open');
 const [copyStatus,setCopyStatus]=useState<'copied'|'failed'>();
 const saving=status==='saving';
 const prompt=text('请读取标记');
 const copyPrompt=async()=>{
  try{await navigator.clipboard.writeText(prompt);setCopyStatus('copied');}
  catch{setCopyStatus('failed');}
 };
 const confirm=async()=>{
  if(saving)return;
  setStatus('saving');
  try{await acknowledge();setStatus('closed');}
  catch{setStatus('failed');}
 };
 return <Dialog open={status!=='closed'} onOpenChange={open=>{if(!open&&!saving)setStatus('closed');}}>
  <CornerFrame asChild><DialogContent className="studio-welcome-dialog" showCloseButton={false}
    onOpenAutoFocus={event=>{event.preventDefault();title.current?.focus({preventScroll:true});}}
    onInteractOutside={event=>{if(status!=='failed')event.preventDefault();}}
    onEscapeKeyDown={event=>{if(saving)event.preventDefault();}}>
   <header>
    <Annotation className="studio-welcome-label" aria-hidden="true">{text('快速上手')}</Annotation>
    <DialogTitle ref={title} tabIndex={-1}>{text('用标记向 Agent 说明修改需求')}</DialogTitle>
    <DialogDescription className="sr-only">{text('先在 Studio 添加标记，再请 Agent 读取。')}</DialogDescription>
   </header>
   <ol className="studio-welcome-steps" role="list">
    <li>
     <span className="studio-welcome-number" aria-hidden="true">01</span>
     <div>
      <h3>{text('在 Studio 添加标记')}</h3>
      <p>{text('在画面下方的 To Agent 写下您想调整的内容，按回车保存。')}</p>
      <p>{text('如需标出具体位置，可先点「点选标记」，再点击画面。')}</p>
     </div>
    </li>
    <li>
     <span className="studio-welcome-number" aria-hidden="true">02</span>
     <div>
      <h3>{text('保存后，请在 Agent 对话中发送：')}</h3>
      <div className="studio-welcome-prompt">
       <blockquote>{prompt}</blockquote>
       <Button type="button" variant="outline" size="sm" data-telemetry-id="studio.welcome.copy-prompt" onClick={()=>void copyPrompt()}>
        {copyStatus==='copied'?<Check aria-hidden="true"/>:<Copy aria-hidden="true"/>}
        {text(copyStatus==='copied'?'已复制':'复制提示词')}
       </Button>
      </div>
      <p role="status" className={copyStatus==='failed'?'studio-welcome-copy-error':'sr-only'}>
       {copyStatus==='copied'?text('已复制'):copyStatus==='failed'?text('复制失败，请选择上方文字复制'):''}
      </p>
     </div>
    </li>
   </ol>
   <dl className="studio-welcome-tools" aria-label={text('常用功能')}>
    <div><dt><Clock3 aria-hidden="true"/>{text('时间线')}</dt><dd>{text('拖动播放头预览')}</dd></div>
    <div><dt><ListChecks aria-hidden="true"/>{text('修改单')}</dt><dd>{text('查看和编辑标记')}</dd></div>
    <div><dt><Download aria-hidden="true"/>{text('导出')}</dt><dd>{text('保存视频文件')}</dd></div>
   </dl>
   {status==='failed'&&<p role="alert" className="studio-field-error">{text('暂时无法保存确认。您可以重试，或点击弹窗外继续。')}</p>}
   <footer>
    <p>{text('更多使用技巧请关注 @帧驭MotionHarness')}</p>
    <Button type="button" data-telemetry-id="studio.welcome.acknowledge" aria-disabled={saving||undefined} onClick={()=>void confirm()}>{text(saving?'正在保存…':'知道了')}</Button>
   </footer>
  </DialogContent></CornerFrame>
 </Dialog>;
}
