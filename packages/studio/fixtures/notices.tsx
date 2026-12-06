import {useEffect,useState,type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {setLocale} from '@motionharness/core/i18n';
import {Button} from '@motionharness/ui/button';
import {StudioChrome,StudioThemeProvider,type StudioTheme} from '../src/lib/theme.js';
import {MonitorNotice,MonitorNotices} from '../src/components/canvas/MonitorNotice.js';
import {ReadonlyNotice} from '../src/components/parameters/ReadonlyNotice.js';
import {WorkspaceErrorNotice} from '../src/components/workspace/WorkspaceErrorNotice.js';
import {PlaybackNotice} from '../src/components/workspace/PlaybackNotice.js';
import {StageControlsSlot} from '../src/components/workspace/stage-slot.js';
import {CanvasStage} from '../src/studio/CanvasStage.js';
import {AiMarkerProvider,type AiMarkerServices} from '../src/studio/ai-markers.js';
import {applyViewportOperation,fitViewport} from '../src/studio/viewport.js';
import {noticeDiagnostic} from '../../ui/fixtures/notice-story.js';
import '@motionharness/ui/styles.css';
import '../dist/studio.css';

setLocale('zh-CN');
const schema=discoverComposition(defineComposition({id:'notice-fixture',width:600,height:360,fps:30,duration:3,component:defineComponent({id:'box',parameters:{placement:field.transform({label:'Position',animatable:true})},component:()=>null})}));
function Scene({children,mount}:{children:ReactNode;mount():void}){
 useEffect(()=>{mount();},[]);
 return <div data-mh-scene data-testid="notice-scene" style={{position:'absolute',width:600,height:360,background:'#6b8b90',color:'#fff',font:'24px Georgia,serif'}}><div style={{padding:30}}>MotionHarness · Editable scene</div>{children}</div>;
}
function Example({theme:initial,compact=false}:{theme:StudioTheme;compact?:boolean}){
 const width=compact?320:600;
 const [theme,setTheme]=useState(initial),[document]=useState(()=>createCompositionDocument(schema));
 const [viewport,setViewport]=useState(()=>fitViewport({x:0,y:0,...document.settings},{width,height:360})),[warning,setWarning]=useState(true);
 const [error,setError]=useState(true);
 const [mounts,setMounts]=useState(0),[retry,setRetry]=useState(0),[interactions,setInteractions]=useState(0);
 const [controlsSlot,setControlsSlot]=useState<HTMLElement|null>(null);
 const markers:AiMarkerServices={active:true,locked:false,markers:[],selected:[],showCanvas:false,showTimeline:false,setShowCanvas:()=>{},setShowTimeline:()=>{},add:async()=>{setInteractions(value=>value+1);},select:()=>{},open:()=>{},leave:()=>{},commit:async()=>{},error:()=>{},manage:()=>{}};
 return <section data-testid={`${initial}-${compact?'narrow':'wide'}-notices`}><h2>{initial} · {compact?'narrow':'wide'} · Studio</h2>
  <StudioThemeProvider theme={theme} persist={false}><StudioChrome><div style={{display:'flex',gap:8,marginBottom:8}}><Button variant="outline" onClick={()=>setTheme(value=>value==='light'?'dark':'light')}>切换主题</Button><Button variant="outline" onClick={()=>setViewport(value=>({...value,scale:value.scale*1.5}))}>缩放场景</Button></div></StudioChrome>
   <div data-studio-shell="" style={{display:'block',containerType:'inline-size',containerName:'studio-workspace',width,height:360,minHeight:0}}><div className="studio-board-shell" data-testid="notice-frame" data-scale={viewport.scale} data-mounts={mounts} data-retries={retry} data-interactions={interactions} style={{width,height:360,padding:0,border:0}}>
    <StageControlsSlot.Provider value={controlsSlot}><AiMarkerProvider value={markers}><MonitorNotices>
     <div className="studio-canvas-mount"><fieldset style={{border:0,padding:0,margin:0,width:'100%',height:'100%'}}><CanvasStage document={document} schema={schema} time={0} buildId="notice-fixture" theme={theme} viewport={viewport} stageSize={{width,height:360}} onViewportChange={operation=>setViewport(value=>applyViewportOperation(value,operation))} pause={()=>{}} commit={async()=>{}} reportError={()=>{}} onSelect={()=>setInteractions(value=>value+1)}>
      {()=> <Scene mount={()=>setMounts(value=>value+1)}><MonitorNotice>预览已暂停</MonitorNotice></Scene>}
     </CanvasStage></fieldset></div>
     {warning&&<ReadonlyNotice monitor reason="此图层未开放画布拖动，已开放的参数可在属性面板编辑。" prompt="让这个元素的位置可以拖动调整。" onDismiss={()=>setWarning(false)}/>}
     {error&&<WorkspaceErrorNotice message={noticeDiagnostic} onDismiss={()=>setError(false)} action={<Button onClick={()=>setRetry(value=>value+1)}>重试</Button>}/>}
    </MonitorNotices></AiMarkerProvider></StageControlsSlot.Provider>
    <div className="studio-stage-float"><div className="studio-stage-view">
     <PlaybackNotice sequential/>
     <StudioChrome className="studio-stage-hud" data-mh-ui-glass="default">
      <span className="studio-stage-controls" ref={setControlsSlot}/>
     </StudioChrome>
    </div></div>
   </div></div>
  </StudioThemeProvider>
 </section>;
}
createRoot(document.getElementById('root')!).render(<main><Example theme="light"/><Example theme="dark"/><Example theme="light" compact/><Example theme="dark" compact/></main>);
