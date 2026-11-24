import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Users } from "lucide-react";
import { UiProvider, UiSurface, type UiTheme } from "@motionharness/ui/provider";
import { Button } from "@motionharness/ui/button";
import { ButtonGroup } from "@motionharness/ui/button-group";
import { ControlFrame } from "@motionharness/ui/control-frame";
import {Dial} from '@motionharness/ui/dial';
import {Meter} from '@motionharness/ui/meter';
import {DiagnosticNotice,Notice} from '@motionharness/ui/notice';
import {PanelSection} from '@motionharness/ui/panel-section';
import {FieldGroup,Field,FieldHeader,FieldLabel,FieldControl,FieldDescription} from '@motionharness/ui/field';
import {Thumbnail} from '@motionharness/ui/swatch';
import {ActionBar} from '@motionharness/ui/action-bar';
import { Badge } from "@motionharness/ui/badge";
import { Input } from "@motionharness/ui/input";
import { Textarea } from "@motionharness/ui/textarea";
import { Checkbox } from "@motionharness/ui/checkbox";
import { Switch } from "@motionharness/ui/switch";
import { Slider, RangeInput } from "@motionharness/ui/slider";
import { Fader } from "@motionharness/ui/fader";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@motionharness/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@motionharness/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@motionharness/ui/select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@motionharness/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@motionharness/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@motionharness/ui/tooltip";
import "@motionharness/ui/styles.css";
import {StudioChrome,StudioThemeProvider} from '../../studio/src/lib/theme';
import {MarkerColorPalette} from '../../studio/src/components/timeline/MarkerColorPalette';
import {ButtonExamples} from './button-examples';
import {WhiteButtons} from './white-buttons';
import {Materials} from './materials';
import {TimelineExample} from './timeline-example';
import './foundation.css';

const requestedTab=new URLSearchParams(window.location.search).get('tab');
const initialTab=requestedTab&&['materials','inputs','states','editors','timeline','studio'].includes(requestedTab)?requestedTab:'materials';

function App() {
  const [theme, setTheme] = useState<UiTheme>("dark");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selected, setSelected] = useState("left");
  const [amount, setAmount] = useState([40]);
  const [loop, setLoop] = useState(false);
  const [point, setPoint] = useState(false);
  const [nativeAmount, setNativeAmount] = useState(40);
  const [angle,setAngle]=useState(45),[panelWidth,setPanelWidth]=useState(320),[draft,setDraft]=useState('保留这段草稿'),[color,setColor]=useState('#ff8a00');
  return <UiProvider theme={theme} labels={{ close: "关闭" }}>
    <UiSurface className="style-library">
      <main style={{ maxWidth: 960, margin: "auto", display: "grid", gap: 24 }}>
        <header style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
          <h1 style={{ font: "600 24px var(--mh-ui-sans)", color: "var(--mh-ui-title)" }}>MotionHarness UI</h1>
          <Badge variant="secondary">共享组件</Badge>
          <Button style={{ marginLeft: "auto" }} variant="outline" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>切换到{theme === "dark" ? "亮色" : "暗色"}</Button>
        </header>
        <section className="style-library-examples">
          <Tabs defaultValue={initialTab}><TabsList className="style-library-tabs"><TabsTrigger value="materials">材质与线条</TabsTrigger><TabsTrigger value="inputs">基础输入</TabsTrigger><TabsTrigger value="states">交互状态</TabsTrigger><TabsTrigger value="editors">编辑控件</TabsTrigger><TabsTrigger value="timeline">时间线与音频</TabsTrigger><TabsTrigger value="studio">Studio 实例</TabsTrigger></TabsList>
            <TabsContent value="materials"><StudioThemeProvider theme={theme} persist={false}><Materials/></StudioThemeProvider></TabsContent>
            <TabsContent value="inputs"><div style={{ display: "grid", gap: 14, paddingTop: 18 }}>
              <Input aria-label="标题" defaultValue="让想法动起来"/>
              <Textarea aria-label="说明" defaultValue="在任意 React 模块使用 MotionHarness UI"/>
              <Select value={selected} onValueChange={setSelected}><SelectTrigger aria-label="入场方向"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="left">从左</SelectItem><SelectItem value="right">从右</SelectItem></SelectContent></Select>
              <Slider aria-label="强度" value={amount} onValueChange={setAmount} min={0} max={100}/>
              <label><Checkbox defaultChecked/> 显示标题</label>
              <label className="style-library-toggle"><Switch checked={loop} onCheckedChange={setLoop}/>循环</label>
              <label className="style-library-toggle"><Switch size="sm"/>紧凑开关</label>
            </div></TabsContent>
            <TabsContent value="states"><div style={{ display: "grid", gap: 18, paddingTop: 18 }}>
              <ButtonExamples/>
              <WhiteButtons/>
              <div data-testid="compact-instruments" style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                <Button variant="outline" size="icon-sm" aria-label="紧凑图标按钮">＋</Button>
                <ButtonGroup size="sm" aria-label="紧凑音频控制"><Button variant="outline" size="icon-sm" aria-label="紧凑锁头">◇</Button><Button variant="outline" size="sm">音频控制</Button></ButtonGroup>
                <ControlFrame size="sm" aria-label="紧凑监听栏"><Button variant="ghost" size="icon-sm" aria-label="紧凑监听开关">♪</Button><Input aria-label="紧凑音量" name="gain" defaultValue="-6" style={{width:36}}/><span>dB</span><div style={{display:'grid',gap:2}}><Meter label="L" value={-12}/><Meter label="R" value={-18}/></div></ControlFrame>
              </div>
              <ButtonGroup aria-label="分段操作"><Button variant="outline">添加</Button><Button variant="outline" aria-pressed={point} onClick={()=>setPoint(value=>!value)}>点选</Button><Button variant="outline" disabled>禁用</Button></ButtonGroup>
              <ButtonGroup aria-label="单个按钮"><Button variant="outline">单个按钮</Button></ButtonGroup>
              <ButtonGroup orientation="vertical" aria-label="竖向分段"><Button variant="outline">上方</Button><Button variant="outline">下方</Button></ButtonGroup>
              <ButtonGroup orientation="vertical" variant="separated" aria-label="菜单操作"><Button variant="outline">独立操作</Button><Button variant="outline" aria-pressed>选中操作</Button></ButtonGroup>
              <ButtonGroup aria-label="带滑块的组合"><Button variant="outline" onClick={()=>setAmount(([value])=>[Math.max(0,value-10)])}>−</Button><Fader style={{width:184}} aria-label="组合强度" value={amount} onValueChange={setAmount} min={0} max={100}/><Button variant="outline" onClick={()=>setAmount(([value])=>[Math.min(100,value+10)])}>＋</Button></ButtonGroup>
              <label>原生范围输入 <RangeInput aria-label="原生强度" appearance="fader" value={nativeAmount} onChange={event=>setNativeAmount(Number(event.target.value))}/></label>
              <Fader aria-label="禁用滑帽" value={[40]} disabled/>
              <Fader track="well" density="compact" aria-label="带背景滑帽" value={amount} onValueChange={setAmount} readout={`${amount[0]}%`}/>
              <ButtonGroup aria-label="背景组合"><Button variant="outline">−</Button><Fader track="well" density="compact" aria-label="组合背景滑帽" value={amount} onValueChange={setAmount} readout={`${amount[0]}%`}/><Button variant="outline">＋</Button></ButtonGroup>
              <Fader orientation="vertical" style={{height:140}} aria-label="竖向滑帽" value={amount} onValueChange={setAmount}/>
              <Input aria-label="无效输入" aria-invalid defaultValue="无效示例"/>
            </div></TabsContent>
            <TabsContent value="editors"><div style={{display:'grid',gap:16,paddingTop:18}}>
              <label>面板宽度 {panelWidth}px<RangeInput aria-label="面板宽度" min={220} max={480} step={20} value={panelWidth} onChange={event=>setPanelWidth(Number(event.target.value))}/></label>
              <FieldGroup style={{width:panelWidth,maxWidth:'100%'}}><PanelSection title="响应式参数" actions={<Badge variant="secondary">草稿保留</Badge>}>
                <Field><FieldHeader><FieldLabel htmlFor="fixture-draft">文字</FieldLabel></FieldHeader><FieldControl><Input id="fixture-draft" value={draft} onChange={event=>setDraft(event.target.value)}/></FieldControl><FieldDescription>改变宽度或折叠面板后继续输入。</FieldDescription></Field>
                <Field density="comfortable"><FieldHeader><FieldLabel>旋转</FieldLabel></FieldHeader><FieldControl><Dial label="独立旋钮" value={angle} angle={angle} min={0} max={360} adjust={(value,delta,fine)=>Math.max(0,Math.min(360,value+delta*(fine ? .1 : 1)))} onBegin={()=>{}} onChange={setAngle} onCommit={()=>{}} onCancel={()=>setAngle(45)}/></FieldControl></Field>
              </PanelSection></FieldGroup>
              <div style={{display:'grid',gap:10}}><Meter label="L" value={-24}/><Meter label="R" value={-2} valueText="−2 dBFS"/></div>
              <Notice tone="warning" title="可编辑状态提示"><p>共享材质随主题切换，业务提交由宿主负责。</p></Notice>
              <DiagnosticNotice title="预览失败" advice="重新连接预览后继续编辑。" diagnostic="Frame preparation failed: WebGL2 is unavailable"
                labels={{details:'诊断详情',copy:'复制诊断',copied:'已复制',copyFailed:'请手动复制诊断。'}}
                collapseLabels={{collapse:'收起诊断',expand:'展开诊断'}}/>
              <div className="style-library-buttons">
                <StudioThemeProvider theme={theme} persist={false}><StudioChrome className="style-library-marker-color">
                  <MarkerColorPalette color={color} onChange={setColor}/>
                </StudioChrome></StudioThemeProvider>
                <Thumbnail style={{width:56,height:36}}>Aa</Thumbnail>
              </div>
              <ActionBar><Button variant="outline">取消</Button><Button>保存</Button></ActionBar>
            </div></TabsContent>
            <TabsContent value="timeline"><TimelineExample/></TabsContent>
            <TabsContent value="studio"><iframe className="style-library-frame" title="Studio 界面实例" src={`/packages/studio/fixtures/style-library.html?theme=${theme}`}/></TabsContent>
          </Tabs>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Button onClick={() => setDialogOpen(true)}>打开弹窗</Button>
            <DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline">打开菜单</Button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem onSelect={() => setSelected("right")}>从右</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
            <Popover><PopoverTrigger asChild><Button variant="outline">打开浮层</Button></PopoverTrigger><PopoverContent>独立模块也能使用 MotionHarness 浮层。</PopoverContent></Popover>
            <TooltipProvider><Tooltip><TooltipTrigger asChild><Button variant="outline">提示</Button></TooltipTrigger><TooltipContent>共享基础组件</TooltipContent></Tooltip></TooltipProvider>
          </div>
        </section>
      </main>
    </UiSurface>
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen}><DialogContent><DialogTitle>导出设置</DialogTitle><DialogDescription>检查浮层主题与焦点恢复。</DialogDescription><Input aria-label="文件名" defaultValue="motion.mp4" /></DialogContent></Dialog>
  </UiProvider>;
}

createRoot(document.getElementById("root")!).render(<App />);
