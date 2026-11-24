import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Activity, Download, Play, Square, Film, Monitor }  from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@motionharness/ui/dialog';
import { startMetrics, stopMetrics, summarizeSamples } from '@motionharness/core/performance';
import { useStudioI18n } from '../../lib/i18n.js';
import { inStudioScope, useStudioScope } from '../../studio/scope.js';
import { performanceShortcut, performanceShortcutPressed } from '../../studio/shortcut-bindings.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@motionharness/ui/tabs';
import { MetricCard, PerformanceEmpty } from './PerformanceUI.js';
import { ExportPerformancePanel, type ExportPerformanceService, type ExportReportPair } from './ExportPerformancePanel.js';
import { DropdownMenuCheckboxItem, DropdownMenuShortcut } from '@motionharness/ui/dropdown-menu';
import { PerformanceMenuSlot } from '../workspace/performance-menu.js';
import { CornerFrame } from '@motionharness/ui/decoration';

type Context = { buildId: string; revision: number; width: number; height: number; fps: number; duration: number; instances?: number; projectType?:'standard'|'pro' };
const stageLabels: Record<string, [string,string]> = {
  'standard.frame-wait': ['场景帧请求往返（含排队与准备）','Scene frame round trip (queue and preparation)'],
  'gpu.presentation': ['GPU 输出尺寸与呈现（CPU）','GPU output setup/presentation CPU'],
  'gpu.draw-pass': ['GPU Pass 提交与检查（CPU）','GPU pass CPU submission/check'],
  'gpu.target-storage': ['GPU 目标纹理存储分配','GPU target storage allocation'],
  'dom.assets-ready': ['DOM 图片与字体就绪等待','DOM assets ready'],
  'dom.clone': ['DOM 克隆与样式内联（含编码）','DOM clone inclusive'],
  'dom.canvas-encode': ['DOM 内 Canvas 复制与 PNG 编码','Canvas PNG encoding'],
  'dom.serialize': ['SVG 序列化','SVG serialization'],
  'dom.svg-decode': ['SVG 解码与栅格化等待','SVG decode async'],
  'dom.draw-readback': ['DOM 位图绘制与读回检查','DOM draw/readback'],
  'gpu.queue': ['GPU 队列等待','GPU queue wait'],
  'gpu.upload': ['GPU 输入上传与准备','GPU input upload'],
  'gpu.uniforms': ['Uniform 反射与绑定','Uniform reflection/bind'],
  'gpu.finish': ['GPU 同步等待（CPU）','GPU finish CPU wait'],
  'gpu.present-copy': ['GPU 输出复制到 Canvas 2D','GPU presentation copy'],
  'gpu.execute': ['GPU 执行路径（CPU，含同步与复制）','GPU execution CPU inclusive'],

  'studio.timeline-rows': ['时间轴构建（含关键帧列表）','Timeline rows (inclusive)'],
  'studio.keyframe-list': ['关键帧列表（含校验）','Keyframe list (inclusive)'],
  'runtime.validate': ['Runtime 文档校验','Runtime validation'],
  'runtime.definitions': ['组件定义收集','Component definitions'],
  'runtime.values': ['实例参数求值','Instance evaluation'],
  'preview.ready-wait': ['帧就绪等待（异步）','Frame readiness (async)'],
  'preview.cancelled-wait': ['被替换帧的等待（异步）','Superseded frame wait (async)'],
  'preview.failed-wait': ['失败帧的等待（异步）','Failed frame wait (async)'],
  'runtime.canvas-draw': ['Canvas 回调（含异步）','Canvas callback (inclusive)'],
  'runtime.bitmap-texture': ['原始位图快照','Raw bitmap snapshot'],
  'runtime.dom-texture': ['DOM 转纹理（异步）','DOM texture (async)'],
  'runtime.gpu-submit': ['GPU 图输入准备与呈现（含等待）','GPU graph inputs/presentation (inclusive)'],
};
const intervalStats = (values: number[]) => summarizeSamples(values.slice(1).map((v,i)=>v-values[i]));
const format = (n: number | null | undefined) => n == null ? '—' : n.toFixed(1);
export function PerformancePanel({ context, startPlayback, currentTime, locked, exportService }: { context: Context; startPlayback(time?:number): void; currentTime?():number; locked: boolean; exportService?: ExportPerformanceService }) {
  const { locale } = useStudioI18n();
  const scope = useStudioScope();
  const setControls = useContext(PerformanceMenuSlot);
  const t = (zh:string,en:string) => locale === 'en' ? en : zh;
  const shortcut = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘⌥⇧P' : performanceShortcut.replace('Cmd/Ctrl', 'Ctrl');
  const [developerEnabled,setDeveloperEnabled] = useState(false);
  const [open,setOpen] = useState(false), [running,setRunning] = useState(false);
  const trigger=<Button data-telemetry-id="performance.open" variant="outline" size="sm" onClick={()=>setOpen(true)} aria-label={t('性能诊断','Performance diagnostics')} aria-keyshortcuts="Control+Alt+Shift+P Meta+Alt+Shift+P" title={t('性能诊断','Performance diagnostics')}><Activity size={16}/><span className="studio-performance-label">{running?t('采样中…','Recording…'):t('性能','Performance')}</span></Button>;
  useLayoutEffect(() => {
    setControls?.({
      menu:<DropdownMenuCheckboxItem data-telemetry-id="topbar.performance" checked={developerEnabled}
        aria-keyshortcuts="Control+Alt+Shift+P Meta+Alt+Shift+P" onCheckedChange={enabled=>setDeveloperEnabled(enabled===true)}>
        <Activity aria-hidden="true"/><span className="studio-performance-menu-label">{t('性能诊断','Performance diagnostics')}</span><DropdownMenuShortcut aria-hidden="true">{shortcut}</DropdownMenuShortcut>
      </DropdownMenuCheckboxItem>,
      trigger:developerEnabled?trigger:null,
    });
  },[setControls,developerEnabled,locale,shortcut,running]);
  // State updates keep the focused menu item mounted; clear the slots only on unmount.
  useLayoutEffect(() => () => setControls?.(null),[setControls]);
  const [exportReports,setExportReports]=useState<ExportReportPair>({});
  const [report,setReport] = useState<ReturnType<typeof buildReport>>();
  const stop = useRef<(() => void) | undefined>(undefined);
  const finishCapture = useRef<(() => void) | undefined>(undefined);
  const latest = useRef(context); latest.current = context;
  useEffect(() => () => stop.current?.(), []);
  useEffect(() => {
    const toggle = (event: KeyboardEvent) => {
      if (!inStudioScope(scope,event) || event.defaultPrevented || event.isComposing || event.repeat || !performanceShortcutPressed(event)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"]')) return;
      event.preventDefault();
      setDeveloperEnabled(enabled => !enabled);
    };
    window.addEventListener('keydown',toggle);
    return () => window.removeEventListener('keydown',toggle);
  },[scope?.root]);
  useEffect(() => {
    if (developerEnabled) return;
    stop.current?.();
    setRunning(false);
    setOpen(false);
    if (exportService?.recording) exportService.setRecording?.(false);
  },[developerEnabled,exportService?.recording,exportService?.setRecording]);
  function buildReport(session: ReturnType<typeof startMetrics>, frames: number[], tasks: PerformanceEntry[], initial: Context, hidden: boolean, supported: boolean) {
    const endedAt = performance.now(), seconds = (endedAt-session.startedAt)/1000;
    const validTasks = tasks.filter(e=>e.startTime<endedAt && e.startTime+e.duration>session.startedAt);
    return {
      format: 'MH_PERF_REPORT_V1', createdAt: new Date().toISOString(), context: initial,
      environment: { userAgent: navigator.userAgent, devicePixelRatio: window.devicePixelRatio, viewport: [window.innerWidth,window.innerHeight] },
      validity: { hiddenDuringSample: hidden, documentChanged: latest.current.buildId!==initial.buildId || latest.current.revision!==initial.revision },
      wallSeconds: seconds,
      raf: { count: frames.length, hz: frames.length/seconds, ...intervalStats(frames) },
      preview: { commits: session.commits.length, commitHz: session.commits.length/seconds, ...intervalStats(session.commits), ready: session.ready.length, readyHz: session.ready.length/seconds },
      longTasks: { supported, count: validTasks.length, totalMs: validTasks.reduce((sum,e)=>sum+Math.max(0,Math.min(endedAt,e.startTime+e.duration)-Math.max(session.startedAt,e.startTime)),0), maxMs: Math.max(0,...validTasks.map(e=>e.duration)) },
      stages: [...session.stages].map(([name,row])=>({ name, count:row.count, totalMs:row.totalMs, meanMs:row.totalMs/row.count, ...summarizeSamples(row.samples), maxMs:row.maxMs, sampled:row.samples.length })).sort((a,b)=>b.totalMs-a.totalMs),
      notes: 'Commit rate is not presented FPS. Standard counts accepted complete scene receipts; its frame wait includes queueing, preparation and cross-site communication. Long tasks cover the Studio main thread, not the isolated scene process. Nested spans and overlapping waits are not additive. Samples capped at 20000 per stage. React production profiling and GPU device timing are not included.',
    };
  }
  const start = (from=0) => {
    if (stop.current) return;
    const sampleStartTime=Math.max(0,Math.min(context.duration,Number.isFinite(from)?from:0)),duration=Math.min(8,context.duration-sampleStartTime);
    if(duration<=0)return;
    const initial = { ...context,sampleStartTime }, session = startMetrics(), frames: number[] = [], tasks: PerformanceEntry[] = [];
    let hidden = document.visibilityState !== 'visible', finished = false, raf = 0;
    const visibility = () => { if(document.visibilityState!=='visible')hidden=true; };
    document.addEventListener('visibilitychange',visibility);
    const supported = typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('longtask');
    const observer = supported ? new PerformanceObserver(list=>tasks.push(...list.getEntries())) : undefined;
    observer?.observe({ type: 'longtask' });
    const tick = () => { frames.push(performance.now()); raf=requestAnimationFrame(tick); };
    raf=requestAnimationFrame(tick);
    const finish = (publish=true) => {
      if(finished)return; finished=true;cancelAnimationFrame(raf);clearTimeout(timer);
      tasks.push(...observer?.takeRecords()??[]);observer?.disconnect();document.removeEventListener('visibilitychange',visibility);
      stopMetrics(session);stop.current=undefined;finishCapture.current=undefined;
      if(publish){setReport(buildReport(session,frames,tasks,initial,hidden,supported));setRunning(false);}
    };
    const timer=setTimeout(()=>finish(),duration*1000);
    stop.current=()=>finish(false);finishCapture.current=()=>finish();
    setRunning(true);setOpen(false);startPlayback(sampleStartTime);
  };
  const download = () => {
    if(!report)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
    const anchor=document.createElement('a');anchor.href=url;anchor.download=`mh-performance-${Date.now()}.json`;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  if (!developerEnabled) return null;
  return <>
    {!setControls&&trigger}
    <Dialog open={open} onOpenChange={setOpen}><CornerFrame asChild tone="neutral" surface><DialogContent className="studio-performance-dialog">
      <header className="studio-perf-header"><div className="studio-perf-heading"><Activity size={21}/><div><DialogTitle>{t('性能诊断','Performance diagnostics')}</DialogTitle><DialogDescription>{t('记录真实运行数据，定位预览与导出的耗时。','Measure real workloads and locate preview and export bottlenecks.')}</DialogDescription></div></div><span className="studio-perf-badge">{t('开发者模式','DEVELOPER')}</span></header>
      <Tabs defaultValue="preview" className="studio-perf-tabs">
      <div className="studio-perf-tabbar"><TabsList><TabsTrigger value="preview"><Monitor size={14}/>{t('预览性能','Preview performance')}</TabsTrigger>{exportService&&<TabsTrigger value="export" disabled={running}><Film size={14}/>{t('导出性能','Export performance')}</TabsTrigger>}</TabsList><span className="studio-perf-context">{context.width} × {context.height} · {context.fps} FPS · {context.projectType==='standard'?t('Standard 场景','Standard scene'):<>{context.instances??0} {t('实例','instances')}</>}</span></div>
      <TabsContent value="preview" className="studio-perf-body">
      <div className="studio-perf-toolbar"><div><h3>{t('播放采样','Playback sampling')}</h3><p>{t('记录最多','Record up to')} {Math.min(8,context.duration)} {t('秒的画面提交与主线程耗时。','seconds of frame commits and main-thread work.')}</p></div><div className="studio-perf-actions"><Button data-telemetry-id="performance.start" disabled={running||locked} onClick={()=>start()}><Play size={13}/>{running?t('正在采样','Recording'):t('从头播放并采样','Play from start & record')} · {Math.min(8,context.duration)}s</Button>{currentTime&&<Button data-telemetry-id="performance.start-current" variant="outline" disabled={running||locked} onClick={()=>start(currentTime())}>{t('从当前位置采样','Record from current position')}</Button>}{running&&<Button data-telemetry-id="performance.stop" variant="outline" onClick={()=>finishCapture.current?.()}><Square size={13}/>{t('停止采样','Stop capture')}</Button>}<Button data-telemetry-id="performance.export" variant="outline" disabled={!report||running} onClick={download}><Download size={13}/>{t('导出 JSON','Export JSON')}</Button></div></div>
      {running&&<p className="studio-perf-status" role="status">{t('请保持页面可见，采样期间不要编辑作品。','Keep the page visible and avoid editing during capture.')}</p>}
      {!report&&!running&&<PerformanceEmpty title={t('还没有预览采样','No preview capture yet')}>{t('开始采样后，面板会暂时收起。保持页面可见，采样结束后回到这里查看结果。','The panel closes during playback. Keep the page visible, then return here to inspect the capture.')}</PerformanceEmpty>}
      {report&&<div className="studio-perf-export" data-testid="performance-report">
        {(report.validity.hiddenDuringSample||report.validity.documentChanged)&&<p className="studio-perf-alert" role="alert">{t('采样期间页面隐藏或作品发生变化，请重新测量。','Page visibility or document changed; please repeat this capture.')}</p>}
        <div className="studio-perf-metrics">
          <MetricCard label={t('画面提交 / 秒','Preview commits / s')} value={format(report.preview.commitHz)} unit="/ s" detail={`${t('就绪帧','Ready frames')} ${format(report.preview.readyHz)} / s`}/>
          <MetricCard label={t('提交间隔 P95','Commit interval P95')} value={format(report.preview.p95Ms)} unit="ms" detail={t('95% 的提交间隔不超过此值','95% of intervals fall below this value')}/>
          <MetricCard label={t('主线程长任务','Main-thread long tasks')} value={report.longTasks.supported?report.longTasks.count:'—'} detail={`${t('累计','Total')} ${format(report.longTasks.totalMs)} ms`}/>
          <MetricCard label={t('最长提交间隔','Longest commit gap')} value={format(report.preview.maxMs)} unit="ms" detail={`${t('采样','Capture')} ${format(report.wallSeconds)} s · rAF ${format(report.raf.hz)} Hz`}/>
        </div>
        <section className="studio-perf-section"><div className="studio-perf-section-header"><h3>{t('阶段耗时','Stage timings')}</h3><span className="studio-perf-note">{t('按累计耗时排序','Sorted by total time')}</span></div><div className="studio-perf-table-wrap"><table className="studio-perf-table"><thead><tr><th>{t('阶段','Stage')}</th><th>{t('次数','Calls')}</th><th>{t('累计 ms','Total ms')}</th><th>{t('平均 ms','Mean ms')}</th><th>P95 ms</th></tr></thead><tbody>{report.stages.map(row=><tr key={row.name}><td>{stageLabels[row.name]?.[locale==='en'?1:0]??row.name}</td><td>{row.count}</td><td>{format(row.totalMs)}</td><td>{format(row.meanMs)}</td><td>{format(row.p95Ms)}</td></tr>)}{report.stages.length===0&&<tr><td colSpan={5}>{t('本次没有可用的阶段记录','No stage samples recorded')}</td></tr>}</tbody></table></div></section>
        <p className="studio-perf-note">{t('提交频率不是屏幕实际 FPS。阶段包含嵌套调用与重叠的异步等待，累计耗时不能相加；GPU 提交耗时不是 GPU 执行时间。','Commit rate is not presented FPS. Nested calls and overlapping async waits are not additive. GPU submission is not device execution time.')}{context.projectType==='standard'&&<> {t('Standard 按完整场景回执计数；帧请求往返包含排队、准备和跨进程通信。长任务仅覆盖 Studio 界面线程。','Standard counts complete scene receipts; frame round trips include queueing, preparation and cross-site communication. Long tasks cover only the Studio UI thread.')}</>}</p>
      </div>}
      </TabsContent>
      {exportService&&<TabsContent value="export" className="studio-perf-body"><ExportPerformancePanel reports={exportReports} setReports={setExportReports} service={{...exportService,openExport:exportService.openExport?()=>{setOpen(false);exportService.openExport?.();}:undefined}}/></TabsContent>}
      </Tabs>
    </DialogContent></CornerFrame></Dialog>
  </>;
}
