import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {setLocale} from '@motionharness/core/i18n';
import {Button} from '@motionharness/ui/button';
import {GlassSurface} from '@motionharness/ui/glass';
import {Notice} from '@motionharness/ui/notice';
import {Popover,PopoverContent,PopoverTrigger} from '@motionharness/ui/popover';
import {Dialog,DialogContent,DialogDescription,DialogTitle} from '@motionharness/ui/dialog';
import {DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuSub,DropdownMenuSubContent,DropdownMenuSubTrigger,DropdownMenuTrigger} from '@motionharness/ui/dropdown-menu';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@motionharness/ui/select';
import {Tooltip,TooltipContent,TooltipProvider,TooltipTrigger} from '@motionharness/ui/tooltip';
import {StudioChrome,StudioThemeProvider,type StudioTheme} from '../src/lib/theme.js';
import {WorkspaceShell} from '../src/components/workspace/WorkspaceShell.js';
import {AgentInput} from '../src/components/agent/AgentInput.js';
import {ViewportControls} from '../src/components/canvas/ViewportControls.js';
import {MarkerToken} from '../src/components/markers/MarkerToken.js';
import '@motionharness/ui/styles.css';
import '../dist/studio.css';

setLocale('zh-CN');
const pending={time:8.4,number:1,color:'#ff6a1a'};
function GlassNotes(){
 const [dialog,setDialog]=useState<'glass'|'solid'|null>(null),[choice,setChoice]=useState('first');
 return <div style={{padding:16,display:'grid',gap:12}}>
  <MarkerToken number={1} color="#ff6a1a">修改单标签</MarkerToken>
  <Notice data-testid="dock-notice">面板内的提示保留清晰的文字。</Notice>
  <StudioChrome><GlassSurface data-testid="nested-glass" style={{padding:12}}>嵌套控件保留材质。</GlassSurface></StudioChrome>
  <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
   <Popover><PopoverTrigger asChild><Button>玻璃浮层</Button></PopoverTrigger><PopoverContent data-testid="glass-popover"><MarkerToken number={2} color="#169cff">浮层内标签</MarkerToken><Notice>浮层内提示</Notice></PopoverContent></Popover>
   <DropdownMenu><DropdownMenuTrigger asChild><Button>玻璃菜单</Button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuSub><DropdownMenuSubTrigger>玻璃子菜单</DropdownMenuSubTrigger><DropdownMenuSubContent><DropdownMenuItem onSelect={()=>setChoice('second')}>子菜单操作</DropdownMenuItem></DropdownMenuSubContent></DropdownMenuSub><DropdownMenuItem>菜单操作</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
   <TooltipProvider delayDuration={0}><Tooltip><TooltipTrigger asChild><Button>玻璃提示</Button></TooltipTrigger><TooltipContent data-testid="glass-tooltip">工具提示</TooltipContent></Tooltip></TooltipProvider>
   <Button onClick={()=>setDialog('glass')}>玻璃弹窗</Button><Button onClick={()=>setDialog('solid')}>普通弹窗</Button>
  </div>
  <Select value={choice} onValueChange={setChoice}><SelectTrigger aria-label="玻璃选项"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="first">选项一</SelectItem><SelectItem value="second">选项二</SelectItem></SelectContent></Select>
  <Dialog open={dialog!==null} onOpenChange={open=>{if(!open)setDialog(null);}}><DialogContent className={dialog==='glass'?'studio-pro-prompt':undefined} data-mh-ui-glass={dialog==='glass'?'dense':undefined}><DialogTitle>材质弹窗</DialogTitle><DialogDescription>弹窗及其遮罩只保留需要的背景模糊。</DialogDescription><Notice data-testid="dialog-notice">弹窗内提示</Notice></DialogContent></Dialog>
 </div>;
}
function App(){
 const [theme,setTheme]=useState<StudioTheme>('dark'),[scale,setScale]=useState(1),[hand,setHand]=useState(false),[pointing,setPointing]=useState(false);
 return <StudioThemeProvider theme={theme} persist={false}>
  <div style={{width:'100vw',height:'100dvh'}}>
   <WorkspaceShell title="Glass material fixture" projectType={new URLSearchParams(location.search).get('mode')==='pro'?'pro':'standard'} saveStatus="已保存" actions={<Button>导出</Button>}
    canvas={()=> <div data-mh-scene="" style={{width:'100%',height:'100%',background:'radial-gradient(circle at 72% 30%,#ff8a3d 0 12%,transparent 36%),repeating-linear-gradient(112deg,#243342 0 60px,#59768b 60px 85px,#243342 85px 160px)',display:'grid',placeItems:'center',color:'#fff',font:'600 50px system-ui'}}>MotionHarness<span data-testid="authored-glass" data-slot="notice" style={{backdropFilter:'blur(2px)'}}>Scene</span></div>}
    stageInfo="1920 × 1080 · 30 FPS" stageControls={<ViewportControls scale={scale} hand={hand} onScale={setScale} onHand={()=>setHand(value=>!value)} onFit={()=>setScale(1)}/>}
    agentInput={<AgentInput locked={false} pointing={pointing} onPointingChange={setPointing} pending={pending} upcoming={{number:2,color:'#ff6a1a'}} onCancelPending={()=>{}} onActivate={()=>{}} submit={async()=>{}} timeLabel="00:08.4"/>}
    inspector={<p>属性</p>} settings={<p>设置</p>} history={<p>版本</p>} notes={<GlassNotes/>} transport={<span>00:08.4 / 00:12</span>}
    toolPanels={{components:<><MarkerToken number={3} color="#169cff">工具面板标签</MarkerToken><Notice>工具面板内提示</Notice></>}}
    timeline={<div style={{padding:30,height:'100%'}}><div data-time-marker-draft="" style={{marginLeft:'65%',width:80,height:28}}><span className="studio-mark-body" style={{position:'relative',display:'block',left:0,top:0,width:80,height:28,background:'#465766',color:'#fff',padding:6}}>01 · 00:08.4</span></div></div>}
    onThemeChange={setTheme} locked={false}/>
  </div>
  <StudioChrome style={{position:'fixed',bottom:10,right:16,zIndex:200}}><Button variant="outline" size="sm" onClick={()=>setTheme(value=>value==='dark'?'light':'dark')}>切换验收主题</Button></StudioChrome>
 </StudioThemeProvider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
