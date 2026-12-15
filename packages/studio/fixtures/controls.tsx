import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {StudioChrome,StudioThemeProvider,type StudioTheme} from '../src/lib/theme.js';
import {TimelineZoomControls} from '../src/components/timeline/TimelineZoomControls.js';
import {RetimeToolbar} from '../src/components/timeline/TimeEditingToolbar.js';
import {Button} from '@motionharness/ui/button';
import {TimelineTransport} from '../src/components/timeline/TimelineTransport.js';
import {ToolbarOverflow} from '../src/components/common/ToolbarOverflow.js';
import {ViewportControls} from '../src/components/canvas/ViewportControls.js';
import {NumericEditor} from '../src/components/parameters/NumericEditor.js';
import {ParameterField} from '../src/components/parameters/ParameterField.js';
import {FieldGroup} from '@motionharness/ui/field';
import {RangeInput} from '@motionharness/ui/slider';
import {Meter} from '@motionharness/ui/meter';
import {InspectorSection} from '../src/components/common/InspectorSection.js';
import {ReadonlyNotice} from '../src/components/parameters/ReadonlyNotice.js';
import {MarkerFlag} from '../src/components/timeline/MarkerGlyph.js';
import {applyTimelineOperation,createTimelineState} from '../src/studio/timeline.js';
import {applyPlaybackOperation,createPlaybackState} from '../src/studio/playback.js';
import '@motionharness/ui/styles.css';
import '../dist/studio.css';

function Example({theme,compact=false}:{theme:StudioTheme;compact?:boolean}){
 const [timeline,setTimeline]=useState(()=>createTimelineState({width:400,duration:4,fps:30}));
 const [playback,setPlayback]=useState(()=>createPlaybackState({duration:4,time:2}));
 const [locked,setLocked]=useState(false),[scale,setScale]=useState(1),[hand,setHand]=useState(false);
 const [curve,setCurve]=useState(false);
 const [value,setValue]=useState(.4),[preview,setPreview]=useState<number>(),[notice,setNotice]=useState('');
 const [panelWidth,setPanelWidth]=useState(320),[textValue,setTextValue]=useState('正在编辑的文本'),[rotation,setRotation]=useState(30);
 const editing=(presentation:'all'|'primary'|'secondary')=><>
  {presentation!=='secondary'&&<Button size="sm" variant="outline" disabled={locked} onClick={()=>setNotice('添加标记')}><MarkerFlag color="#ed6415"/><span>AI 标记</span></Button>}
  {presentation!=='primary'&&<>
   <Button size="sm" variant="outline" disabled={locked} onClick={()=>setNotice('点选标记')}>点选标记</Button>
   <Button size="sm" variant="outline" onClick={()=>setNotice('标记设置')}>AI 标记设置</Button>
   <RetimeToolbar presentation={presentation} locked={locked} hasRetimeTarget closeRetime={()=>setNotice('关闭变速')} addSpeedPoint={()=>setNotice('添加速度点')}/>
  </>}
 </>;
 return <section data-testid={`${theme}-${compact?'compact':'wide'}`}>
  <h2>{theme==='light'?'亮色':'暗色'} · {compact?'窄窗口与菜单':'完整工具栏'}</h2>
  <StudioThemeProvider initialTheme={theme} persist={false}><StudioChrome className="fixture-chrome">
   <div className="fixture-workspace" style={{width:compact?540:1200}}><div className="studio-transport">
    {!compact?<TimelineTransport curveOpen={curve} onCurveToggle={()=>setCurve(value=>!value)} state={playback} timeline={timeline} fps={30} locked={locked} markers={editing} canAddKeyframe onAddKeyframe={async()=>setNotice('添加关键帧')} playback={op=>setPlayback(current=>applyPlaybackOperation(current,op))} operation={op=>setTimeline(current=>applyTimelineOperation(current,op))}/>:<><TimelineZoomControls compact timeline={timeline} time={2} locked={locked} operation={op=>setTimeline(current=>applyTimelineOperation(current,op))}/><ToolbarOverflow label="更多工具" telemetryId="fixture.more">{editing('secondary')}</ToolbarOverflow></>}
    <output aria-label="时间线比例">{timeline.pixelsPerSecond.toFixed(2)} px/s</output>
   </div></div>
   {!compact&&<><StudioChrome className="studio-view-controls" data-studio-canvas-tools="" style={{width:'fit-content',margin:'12px 14px'}}><ViewportControls scale={scale} hand={hand} onHand={()=>setHand(value=>!value)} onScale={setScale} onFit={()=>setScale(1)}/></StudioChrome>
    <div className="fixture-field"><span>透明度</span><NumericEditor label="透明度" value={value} previewValue={preview} contextKey={`fixture:${theme}`} disabled={locked} min={0} max={1} step={.01} showRange onPreview={setPreview} onCommit={async next=>setValue(next)}/><output aria-label="已保存透明度">{value}</output></div>
    <div className="fixture-field"><label>面板宽度 {panelWidth}px<RangeInput aria-label={`${theme}面板宽度`} min={220} max={480} step={20} value={panelWidth} onChange={event=>setPanelWidth(Number(event.target.value))}/></label></div>
    <FieldGroup style={{width:panelWidth,maxWidth:'100%',padding:12}}><InspectorSection title="参数与状态">
      <ParameterField parameter={{kind:'text',label:'面板文字',default:''}} value={textValue} contextKey={`text:${theme}`} testId={`${theme}-text`} onCommit={async next=>setTextValue(String(next))}/>
      <ParameterField parameter={{kind:'number',basicProperty:'rotation',label:'面板旋转',default:0}} value={rotation} contextKey={`rotation:${theme}`} testId={`${theme}-rotation`} onCommit={async next=>setRotation(Number(next))}/>
      <ReadonlyNotice reason="这个参数由源码计算" prompt="请开放这个参数"/>
      <div style={{display:'grid',gap:8}}><Meter label="L" value={-24}/><Meter label="R" value={-2}/></div>
      <div style={{display:'flex',gap:10}}><MarkerFlag color="#169cff"/><MarkerFlag color="#ed6415" autoDelete/><MarkerFlag color="#35cf4a" completed/><MarkerFlag color="#ed6415" presentation="canvas" compact autoDelete/></div>
    </InspectorSection></FieldGroup></>}
   <label className="fixture-lock"><input type="checkbox" checked={locked} onChange={event=>setLocked(event.target.checked)}/>锁定编辑</label>
   <span className="fixture-notification" role="status">{notice}</span>
  </StudioChrome></StudioThemeProvider>
 </section>;
}

createRoot(document.getElementById('root')!).render(<main><Example theme="light"/><Example theme="dark"/><Example theme="light" compact/><Example theme="dark" compact/></main>);
