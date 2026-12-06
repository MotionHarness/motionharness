import * as React from 'react';
import {createRoot} from 'react-dom/client';
import {Play,Plus} from 'lucide-react';
import {StudioThemeProvider,StudioChrome} from '../src/lib/theme.js';
import {Button} from '@motionharness/ui/button';
import {Badge} from '@motionharness/ui/badge';
import {Textarea} from '@motionharness/ui/textarea';
import {Separator} from '@motionharness/ui/separator';
import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem,DropdownMenuSeparator} from '@motionharness/ui/dropdown-menu';
import {Input} from '@motionharness/ui/input';
import {Label} from '@motionharness/ui/label';
import {Checkbox} from '@motionharness/ui/checkbox';
import {Switch} from '@motionharness/ui/switch';
import {Slider} from '@motionharness/ui/slider';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle,DialogTrigger} from '@motionharness/ui/dialog';
import {Tooltip,TooltipProvider,TooltipTrigger,TooltipContent} from '@motionharness/ui/tooltip';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from '@motionharness/ui/select';
import {Tabs,TabsList,TabsTrigger,TabsContent} from '@motionharness/ui/tabs';
import {Popover,PopoverTrigger,PopoverContent} from '@motionharness/ui/popover';
import '@motionharness/ui/styles.css';
import '../dist/studio.css';
function Foundation(){
 const [position,setPosition]=React.useState(24);const [loop,setLoop]=React.useState(false);const [action,setAction]=React.useState('未选择操作');
 return <><StudioChrome style={{minHeight:'100vh',background:'var(--studio-background)',padding:32}}>
  <header style={{display:'flex',alignItems:'center',gap:16,borderBottom:'1px solid var(--studio-border)',paddingBottom:20}}><span style={{font:'bold 24px var(--studio-sans)',color:'var(--studio-title)'}}>MotionHarness</span><span>Studio / 基础组件验收</span></header>
  <div style={{maxWidth:920,margin:'32px auto',display:'grid',gridTemplateColumns:'1fr 1fr',gap:24}}>
   <section style={{padding:24,border:'1px solid var(--studio-border)',borderRadius:8,background:'var(--studio-panel)'}}>
    <h1 style={{font:'600 22px var(--studio-sans)',marginBottom:24,color:'var(--studio-title)'}}>属性</h1>
    <Tabs defaultValue="content"><TabsList><TabsTrigger value="content">内容</TabsTrigger><TabsTrigger value="motion">动效</TabsTrigger></TabsList>
     <TabsContent value="content"><div style={{display:'grid',gap:12,paddingTop:16}}><Label htmlFor="title">标题</Label><Input id="title" defaultValue="让想法动起来"/><Label htmlFor="direction">入场方向</Label><Select defaultValue="left"><SelectTrigger id="direction"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="left">从左侧</SelectItem><SelectItem value="right">从右侧</SelectItem><SelectItem value="bottom">从下方</SelectItem></SelectContent></Select>
     <Label>水平位置 · {position}</Label><Slider aria-label="水平位置" value={[position]} onValueChange={value=>setPosition(value[0])} min={0} max={100}/>
     <label style={{display:'flex',gap:10,alignItems:'center',marginTop:12}}><Checkbox defaultChecked/>显示标题</label><label style={{display:'flex',gap:10,alignItems:'center'}}><Switch checked={loop} onCheckedChange={setLoop}/>循环预览</label></div></TabsContent>
     <TabsContent value="motion"><p style={{paddingTop:16}}>由统一 MotionHarness 时间驱动</p></TabsContent>
    </Tabs>
   </section>
   <section style={{padding:24,border:'1px solid var(--studio-border)',borderRadius:8,background:'var(--studio-panel)'}}>
    <h2 style={{font:'600 22px var(--studio-sans)',marginBottom:24,color:'var(--studio-title)'}}>交互状态</h2><div style={{display:'flex',flexWrap:'wrap',gap:10}}><Button><Play/>播放</Button><Button variant="outline">启用关键帧</Button><Button disabled>不可编辑</Button><Button disabled aria-busy="true" variant="secondary">处理中</Button><Badge variant="secondary">已保存</Badge><TooltipProvider><Tooltip><TooltipTrigger asChild><Button size="icon" variant="outline" aria-label="添加"><Plus/></Button></TooltipTrigger><TooltipContent>添加组件</TooltipContent></Tooltip></TooltipProvider>
     <Popover><PopoverTrigger asChild><Button variant="ghost">不可编辑原因</Button></PopoverTrigger><PopoverContent aria-label="不可编辑原因"><p>位置由代码动画控制。</p><p>建议：将这段位置动画烘焙为关键帧。</p></PopoverContent></Popover>
     <DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline">工程菜单</Button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem onSelect={()=>setAction('已选择重命名')}>重命名</DropdownMenuItem><DropdownMenuSeparator/><DropdownMenuItem disabled>合并作品（暂不支持）</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
     <Dialog><DialogTrigger asChild><Button variant="outline">导出设置</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>导出 MP4</DialogTitle><DialogDescription>检查当前作品的输出配置。</DialogDescription></DialogHeader><Label htmlFor="export-name">文件名称</Label><Input id="export-name" defaultValue="motion.mp4"/><Button>确认配置</Button></DialogContent></Dialog>
    </div><p style={{marginTop:24,color:'var(--studio-muted)'}}>用 Tab 检查焦点；用 Escape 关闭浮层。</p><Separator style={{marginTop:16,marginBottom:16}}/><Textarea aria-label="建议 prompt" placeholder="简短描述想调整的内容"/><p role="status" style={{marginTop:8}}>{action}</p><div style={{display:"grid",gap:8,marginTop:16}}><Label htmlFor="invalid-size">宽度（错误状态示例）</Label><Input id="invalid-size" defaultValue="-12" aria-invalid="true" aria-describedby="invalid-size-error"/><p id="invalid-size-error" style={{color:"var(--studio-danger)"}}>宽度必须大于 0</p><Input aria-label="锁定输入示例" value="导出期间不可编辑" disabled readOnly/></div><p style={{marginTop:12,color:'var(--studio-muted)'}}>这是控件验收页，不替代实际工程验收。</p>
   </section>
  </div>
 </StudioChrome><div id="authored-island" style={{position:'fixed',bottom:12,left:12,background:'#fff',color:'#000',font:'16px serif',padding:8}}><button className="bg-primary h-9">作品原生按钮</button><span>独立画面 · 不随 Studio 主题变化</span></div></>;
}
createRoot(document.getElementById('root')!).render(<StudioThemeProvider><Foundation/></StudioThemeProvider>);
