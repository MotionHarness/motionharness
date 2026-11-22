import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Download} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {Panel} from '@motionharness/ui/panel';
import {StudioChrome,StudioThemeProvider} from '../src/lib/theme.js';
import {PreviewSettingsMenu} from '../src/components/canvas/PreviewSettingsMenu.js';
import {ViewportControls} from '../src/components/canvas/ViewportControls.js';
import {MarkerKeepSwitch} from '../src/components/markers/MarkerKeepSwitch.js';
import {MarkerColorPalette} from '../src/components/timeline/MarkerColorPalette.js';
import {ExportStatus} from '../src/components/workspace/ExportStatus.js';
import {PlaybackNotice} from '../src/components/workspace/PlaybackNotice.js';
import {defaultPreviewSettings} from '../src/studio/preview-settings.js';
import type {StudioExport} from '../src/studio/ExportDialog.js';
import '@motionharness/ui/styles.css';
import '../dist/studio.css';
import './style-library.css';

function StudioExamples(){
 const [rendering,setRendering]=useState(true);
 const [notice,setNotice]=useState(0);
 const [kept,setKept]=useState(true);
 const [color,setColor]=useState('#ed6415');
 const [scale,setScale]=useState(1);
 const [hand,setHand]=useState(false);
 const [settings,setSettings]=useState(defaultPreviewSettings);
 const [sequential,setSequential]=useState(true);
 const task:StudioExport={
  id:'library-example',phase:rendering?'rendering':'completed',locked:rendering,
  cancelRequested:false,rendered:!rendering,saved:!rendering,progress:{completed:48,total:100},
 };
 return <StudioChrome className="style-examples">
  <Panel asChild><section>
   <h2>后台导出</h2>
   <div className="studio-top-actions style-export">
    <ExportStatus task={task} open={()=>setRendering(value=>!value)}/>
    <Button onClick={()=>setRendering(true)}><Download size={14}/>导出</Button>
   </div>
  </section></Panel>
  <Panel asChild><section>
   <h2>标记设置</h2>
   <div className="style-marker">
    <MarkerColorPalette color={color} onChange={setColor}/>
    <MarkerKeepSwitch checked={kept} onChange={setKept}/>
   </div>
  </section></Panel>
  <Panel asChild><section className="style-preview">
   <div className="style-preview-heading"><h2>预览性能提示</h2><Button variant="outline" size="sm" onClick={()=>setNotice(value=>value+1)}>重置提示</Button></div>
   <div className="style-monitor" data-studio-shell="">
    <div className="studio-stage-view">
     <PlaybackNotice key={notice} sequential={sequential}/>
     <StudioChrome className="studio-stage-hud" data-mh-ui-glass="default">
      <StudioChrome className="studio-view-controls" data-studio-canvas-tools="">
       <ViewportControls scale={scale} hand={hand} onHand={()=>setHand(value=>!value)} onScale={setScale} onFit={()=>setScale(1)}
        settings={<PreviewSettingsMenu project={{width:1920,height:1080,fps:30}} settings={settings} change={setSettings}
         sequential={sequential} changeSequential={setSequential} locked={false}/>}/>
      </StudioChrome>
     </StudioChrome>
    </div>
   </div>
  </section></Panel>
 </StudioChrome>;
}

const theme=new URLSearchParams(location.search).get('theme')==='light'?'light':'dark';
document.documentElement.style.colorScheme=theme;
createRoot(document.getElementById('root')!).render(<StudioThemeProvider theme={theme} persist={false}><StudioExamples/></StudioThemeProvider>);
