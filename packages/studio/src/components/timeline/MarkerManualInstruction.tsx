import {useEffect,useState} from 'react';
import {Button} from '@motionharness/ui/button';
import {Check,ChevronDown,Copy} from 'lucide-react';
import {useStudioI18n} from '../../lib/i18n.js';

export function MarkerManualInstruction({open}:{open?:boolean}){
 const {text,locale}=useStudioI18n();
 const [status,setStatus]=useState<'copied'|'failed'>();
 const prompt=text('请读取工程中的 AI 标记，按评论逐项修改。');
 const copy=async()=>{
  try{await navigator.clipboard.writeText(prompt);setStatus('copied');}
  catch{setStatus('failed');}
 };
 useEffect(()=>setStatus(undefined),[locale]);
 return <section className="studio-marker-manual-guide" aria-label={text('本次手动读取')}>
  <details open={open}>
   <summary><b>{text('本次手动读取')}</b><ChevronDown size={12} aria-hidden="true"/></summary>
   <div className="studio-marker-manual-content">
    <div className="studio-marker-agent-example"><span>{prompt}</span><Button type="button" size="sm" variant="ghost" data-telemetry-id="markers.copy-example" aria-label={text(status==='copied'?'已复制':'复制读取提示词')} onClick={()=>void copy()}>{status==='copied'?<Check size={12}/>:<Copy size={12}/>}<span>{text(status==='copied'?'已复制':'复制提示词')}</span></Button></div>
    {status&&<p role="status" className={status==='copied'?'sr-only':undefined}>{text(status==='copied'?'已复制':'复制失败，请选择上方文字复制')}</p>}
   </div>
  </details>
 </section>;
}
