import {useEffect,useState,type Ref} from 'react';
import {Button} from '@motionharness/ui/button';
import {Check,Copy} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';

export function CopyMarkerPrompt({buttonRef}:{buttonRef?:Ref<HTMLButtonElement>}){
 const {text,locale}=useStudioI18n();
 const [status,setStatus]=useState<'copied'|'failed'>();
 const prompt=text('请读取工程中的 AI 标记，按评论逐项修改。');
 useEffect(()=>setStatus(undefined),[locale]);
 const copy=async()=>{
  try{await navigator.clipboard.writeText(prompt);setStatus('copied');}
  catch{setStatus('failed');}
 };
 return <div className="studio-marker-prompt">
  <Button ref={buttonRef} type="button" size="sm" variant="ghost" data-quick-start-anchor="copy" data-telemetry-id="markers.copy-example" onClick={()=>void copy()}>
   {status==='copied'?<Check size={13} aria-hidden="true"/>:<Copy size={13} aria-hidden="true"/>}
   {text(status==='copied'?'已复制':'复制读取提示词')}
  </Button>
  {status==='failed'&&<p>{prompt}</p>}
  {status&&<span role="status" className={status==='copied'?'sr-only':undefined}>{text(status==='copied'?'已复制':'复制失败，请选择上方文字复制')}</span>}
 </div>;
}
