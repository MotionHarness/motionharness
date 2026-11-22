import {useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import {Hand,Maximize,MousePointer2,RotateCcw} from 'lucide-react';
import {GlassSurface,GlassToolbar} from '@motionharness/ui/glass';
import {Annotation,ConnectorLine,CornerFrame} from '@motionharness/ui/decoration';
import {Button} from '@motionharness/ui/button';
import {Fader} from '@motionharness/ui/fader';
import {Input} from '@motionharness/ui/input';
import {Panel} from '@motionharness/ui/panel';
import {RangeInput} from '@motionharness/ui/slider';
import {Separator} from '@motionharness/ui/separator';
import './materials.css';

export function Materials(){
 const [replay,setReplay]=useState(0),[hand,setHand]=useState(false),[selected,setSelected]=useState(true),[zoom,setZoom]=useState(100),[offset,setOffset]=useState(0);
 const [note,setNote]=useState('让标题的入场再轻一点');
 const stage=useRef<HTMLDivElement>(null),target=useRef<HTMLDivElement>(null),moment=useRef<HTMLDivElement>(null);
 const [connection,setConnection]=useState<{d:string;viewBox:string;gradientTransform:string}>();
 useLayoutEffect(()=>{
  if(!selected){setConnection(undefined);return;}
  const frame=stage.current,start=target.current,end=moment.current;if(!frame||!start||!end)return;
  const measure=()=>{
   const box=frame.getBoundingClientRect(),a=start.getBoundingClientRect(),b=end.getBoundingClientRect();
   const x0=a.left+a.width/2-box.left,y0=a.top+a.height/2-box.top,x1=b.left+b.width/2-box.left,y1=b.top-box.top,middle=(y0+y1)/2;
   const next={d:`M${x0} ${y0}C${x0} ${middle} ${x1} ${middle} ${x1} ${y1}`,viewBox:`0 0 ${box.width} ${box.height}`,gradientTransform:`matrix(${x1-x0} ${y1-y0} ${y0-y1} ${x1-x0} ${x0} ${y0})`};
   setConnection(previous=>previous?.d===next.d&&previous.viewBox===next.viewBox?previous:next);
  };
  const observer=new ResizeObserver(measure);for(const node of [frame,start,end])observer.observe(node);measure();return()=>observer.disconnect();
 },[selected]);
 return <div className="material-gallery">
  <header className="material-heading"><div><h2>玻璃、光线与标记</h2><p>工具栏与浮动面板共用毛玻璃，细线连接画面中的位置与时间。</p></div><Button variant="outline" size="sm" onClick={()=>setReplay(value=>value+1)}><RotateCcw size={14}/>重播光线</Button></header>
  <div ref={stage} className="material-stage" data-testid="material-stage" style={{'--material-offset':`${offset}%`} as CSSProperties}>
   <div className="material-picture" data-mh-scene=""><div className="material-picture-grid"/><div className="material-orb"/><div className="material-slabs"/><div className="material-picture-title">Make<br/>it move<span>.</span></div></div>
   <Annotation className="material-scene-caption">FRAME 024 / 1920 × 1080</Annotation>
   <GlassToolbar key={`toolbar-${replay}`} className="material-toolbar" aria-label="毛玻璃预览工具栏">
    <Button variant="ghost" size="icon-sm" aria-label="手形工具" aria-pressed={hand} onClick={()=>setHand(value=>!value)}><Hand size={15}/></Button>
    <Separator orientation="vertical"/>
    <Fader aria-label="毛玻璃工具栏缩放" min={50} max={250} step={10} value={[zoom]} onValueChange={([value])=>setZoom(value)} density="compact" readout={`${zoom}%`}/>
    <Button variant="ghost" size="icon-sm" aria-label="适合示例画面" onClick={()=>setZoom(100)}><Maximize size={15}/></Button>
   </GlassToolbar>
   <GlassSurface key={`note-${replay}`} variant="dense" className="material-note" data-testid="glass-note">
    <header><span>01</span><strong>调整入场节奏</strong><Annotation>00:08.4</Annotation></header>
    <p>同一套玻璃材质用于画面标记、工具栏和输入区域。</p>
    <small>边缘高光沿两条对角线收拢。</small>
   </GlassSurface>
   <CornerFrame ref={target} className="material-target" active={selected}><span>01</span><Annotation>SELECTED</Annotation></CornerFrame>
   {selected&&connection&&<ConnectorLine key={`line-${replay}`} className="material-connector" preserveAspectRatio="none" {...connection}/>}
   <div className="material-track"><span>00:00</span><i/><span>00:12</span></div>
   {selected&&<CornerFrame ref={moment} active className="material-moment"><b>01</b><span>00:08.4</span></CornerFrame>}
   <GlassSurface key={`input-${replay}`} className="material-input">
    <GlassSurface asChild variant="edge" active={selected}><Button variant="ghost" size="sm" aria-label="切换示例标记" aria-pressed={selected} onClick={()=>setSelected(value=>!value)}><MousePointer2 size={14}/><span>标记</span><kbd>M</kbd></Button></GlassSurface>
    <Annotation>TO AGENT</Annotation><Input aria-label="示例修改说明" value={note} onChange={event=>setNote(event.target.value)}/>
   </GlassSurface>
  </div>
  <label className="material-background-control"><span>移动背景，查看毛玻璃效果</span><RangeInput aria-label="玻璃示例背景位置" min={-45} max={45} value={offset} onChange={event=>setOffset(Number(event.target.value))}/></label>
  <div className="material-specimens">
   <section><header><Annotation>01 / CORNERS</Annotation><h3>角标与选择状态</h3></header><div className="material-corner-samples"><CornerFrame><span>默认</span></CornerFrame><CornerFrame asChild active><button type="button" aria-pressed="true">选中 · 可聚焦</button></CornerFrame></div><p>悬停或聚焦时角标点亮，选中状态使用橙色。</p></section>
   <section><header><Annotation>02 / CONNECTION</Annotation><h3>细线与流动光点</h3></header><div className="material-line-sample"><ConnectorLine key={replay} viewBox="0 0 400 66" preserveAspectRatio="none" d="M16 14C150 14 230 52 384 52" gradientTransform="matrix(368 38 -38 368 16 14)"/><span>画面标记</span><span>时间线</span></div><p>线条先描出路径，随后由一束暖光沿线流动。</p></section>
  </div>
  <Panel asChild><section className="material-content-panel"><h3>内容面板</h3><p>用于账户资料、投稿表单和模板体验。</p></section></Panel>
 </div>;
}
