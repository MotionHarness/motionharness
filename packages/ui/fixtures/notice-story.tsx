import {useEffect,useState,type ReactNode} from 'react';
import {UiProvider,UiSurface,type UiTheme} from '@motionharness/ui/provider';
import {Notice,NoticeDescription,NoticeStack} from '@motionharness/ui/notice';
import {Button} from '@motionharness/ui/button';

export const noticeDiagnostic='Preview failed; retaining the last valid frame: Frame preparation failed: Error: WebGL2 is unavailable\n'+Array.from({length:30},(_,index)=>`    at 原始素材-${index}.tsx:42:8`).join('\n');

function Scene({children,mount}:{children:ReactNode;mount():void}){
 useEffect(()=>{mount();},[]);
 return <div data-mh-scene data-testid="notice-scene" style={{position:'absolute',width:600,height:360,background:'#6b8b90',color:'#fff',font:'24px Georgia,serif'}}><div style={{padding:30}}>MotionHarness · Editable scene</div>{children}</div>;
}

export function NoticeStory({theme:initial,compact=false}:{theme:UiTheme;compact?:boolean}){
 const [theme,setTheme]=useState(initial),[scale,setScale]=useState(1),[warning,setWarning]=useState(true),[copied,setCopied]=useState('');
 const [mounts,setMounts]=useState(0),[retry,setRetry]=useState(0),[interaction,setInteraction]=useState(0);
 return <section data-testid={`${initial}-${compact?'narrow':'wide'}-notices`}><h2>{initial} · {compact?'narrow':'wide'} · UI</h2>
  <UiProvider theme={theme}><UiSurface><div style={{display:'flex',gap:8,marginBottom:8}}><Button variant="outline" onClick={()=>setTheme(value=>value==='light'?'dark':'light')}>切换主题</Button><Button variant="outline" onClick={()=>setScale(value=>value===1?1.5:1)}>缩放场景</Button></div></UiSurface>
   <div data-testid="notice-frame" data-scale={scale} data-mounts={mounts} data-retries={retry} data-interactions={interaction} style={{position:'relative',width:compact?320:600,height:360,overflow:'hidden'}}>
    <NoticeStack><div style={{transform:`scale(${scale})`,transformOrigin:'0 0'}} onPointerDown={()=>setInteraction(value=>value+1)} onClick={()=>setInteraction(value=>value+1)}>
     <Scene mount={()=>setMounts(value=>value+1)}><Notice portal>预览已暂停</Notice></Scene>
    </div>
    <Notice portal role="note" aria-label="预览性能提示">逐帧慢放中 · 监视器右下角齿轮可调整</Notice>
    {warning&&<Notice portal tone="warning" onDismiss={()=>setWarning(false)} dismissLabel="关闭编辑提示"><p>此处使用自由 React 布局，未开放画布拖动。</p><NoticeDescription>建议 prompt：让这个元素的位置可以拖动调整。</NoticeDescription><Button variant="outline" onClick={async()=>{await navigator.clipboard.writeText('让这个元素的位置可以拖动调整。');setCopied('已复制');}}>复制建议</Button>{copied&&<NoticeDescription role="status">{copied}</NoticeDescription>}</Notice>}
    <Notice portal tone="error"><p>预览失败，已保留最后一帧有效画面</p><details><summary>诊断详情</summary><pre>{noticeDiagnostic}</pre></details><Button onClick={()=>setRetry(value=>value+1)}>重试</Button></Notice>
    </NoticeStack>
   </div>
  </UiProvider>
 </section>;
}
