import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Activity, Upload, Download, Trash2, ArrowUpRight } from 'lucide-react';
import { EmptyState } from '@motionharness/ui/empty-state';
import { Switch } from '@motionharness/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@motionharness/ui/select';
import { Button } from '@motionharness/ui/button';

export function MetricCard({label,value,unit,detail}:{label:string;value:ReactNode;unit?:string;detail?:ReactNode}) {
  return <div className="studio-perf-metric"><span>{label}</span><strong>{value}{unit&&<small> {unit}</small>}</strong>{detail&&<small>{detail}</small>}</div>;
}
export function PerformanceEmpty({title,children}:{title:string;children:ReactNode}) {
  return <EmptyState className="studio-perf-empty" icon={<Activity size={22}/>} title={title} description={children}/>;
}
import { parseExportPerformance, exportReportIssues, type ExportFrameMetrics, type ExportPerformanceReport } from '@motionharness/core/export-performance';
import { summarizeSamples } from '@motionharness/core/performance';
import { chooseExportFile, supportsExportFilePicker } from '../../studio/export-file.js';
import type { StudioRequest } from '../../studio/transport.js';
import type { StudioExport } from '../../studio/ExportDialog.js';
import { useStudioI18n } from '../../lib/i18n.js';
export interface ExportPerformanceService { request: StudioRequest; task?: StudioExport | null; recording?: boolean; setRecording?(enabled:boolean):void; openExport?():void }
const labels: Record<string,string> = {
  totalMs:'单帧处理', prepareMs:'画面准备（含提交与等待）', reactMs:'React 提交', readyMs:'画面与资源等待',
  captureMs:'截图往返（含远端准备与截图）', hostCaptureMs:'宿主截图', decodeMs:'PNG 解码', drawMs:'编码帧转换', blendMs:'运动模糊合成', sampleCount:'每帧采样次数',
  queueWaitMs:'帧就绪后排队', artifactMs:'输出文件整理', submitMs:'帧提交与写入', audioMs:'音频处理（含混音与提交）', audioMixMs:'音频混音', audioSubmitMs:'音频提交',
  encodeLatencyMs:'编码产出延迟（含排队）', encoderInitMs:'编码器初始化', resourcesMs:'素材准备', finalizeMs:'完成编码与文件封装',
  uploadMs:'文件传回宿主（含写入）', hostWriteMs:'宿主写入与校验', hostBrowserMs:'浏览器启动', hostPageMs:'页面导航',
  hostValidationMs:'请求校验与任务准备', hostCleanupMs:'浏览器清理', hostMetadataMs:'诊断信息准备', firstCaptureMs:'请求至首帧截图完成',
};
const statusLabel:Record<string,string>={completed:'已完成',cancelled:'已取消',failed:'失败',running:'采集中','legacy-summary':'历史报告 · 仅总耗时'};
export function chartFrames(rows: ExportFrameMetrics[], metric: string, buckets=350) {
  const stride=Math.max(1,Math.ceil(rows.length/buckets)), result:ExportFrameMetrics[]=[];
  for(let i=0;i<rows.length;i+=stride){
    const group=rows.slice(i,i+stride).filter(r=>typeof r[metric as keyof ExportFrameMetrics]==='number');
    if(!group.length)continue;
    const sorted=[...group].sort((a,b)=>(a[metric as keyof ExportFrameMetrics] as number)-(b[metric as keyof ExportFrameMetrics] as number));
    const selected=[...new Set([group[0],sorted[0],sorted[sorted.length-1],group[group.length-1]])].sort((a,b)=>a.time-b.time);
    result.push(...selected);
  }
  return result;
}
export interface ExportReportPair { a?: ExportPerformanceReport; b?: ExportPerformanceReport; loadedTaskId?: string }
export function ExportPerformancePanel({ service, reports, setReports }: { service: ExportPerformanceService; reports?: ExportReportPair; setReports?: Dispatch<SetStateAction<ExportReportPair>> }) {
  const {text,locale}=useStudioI18n();
 const ms=(v?:number)=>v===undefined?text('未采集'):`${v.toFixed(2)} ms`;
 const seconds=(v?:number)=>v===undefined?text('未采集'):`${(v/1000).toFixed(2)} s`;
  const [localReports,setLocalReports]=useState<ExportReportPair>({});
  const pair=reports??localReports,update=setReports??setLocalReports,{a,b}=pair;
  const setA=(value:ExportPerformanceReport|undefined)=>update(previous=>({...previous,a:value}));
  const setB=(value:ExportPerformanceReport)=>update(previous=>({...previous,b:value}));
  const [error,setError]=useState(''),[metric,setMetric]=useState('totalMs'),[selected,setSelected]=useState<ExportFrameMetrics>();
  const aFile=useRef<HTMLInputElement>(null),bFile=useRef<HTMLInputElement>(null);
  const task=service.task;
  useEffect(()=>{
    let active=true;
    if(task?.recordPerformance&&!task.locked&&pair.loadedTaskId!==task.id){
      void service.request(`exports/${task.id}/performance`).then(value=>{if(active){const report=parseExportPerformance(value);update(previous=>({...previous,b:report,loadedTaskId:task.id}));setSelected(undefined);setError('');}}).catch(cause=>{if(active)setError(String(cause));});
    }
    return()=>{active=false;};
  },[task?.id,task?.phase,task?.locked,task?.recordPerformance,service.request,pair.loadedTaskId,update]);
  const load=async(file:File|undefined,side:'a'|'b')=>{
    if(!file)return;
    try{
      if(file.size>64*1024*1024)throw new Error('报告超过 64 MiB，请使用较短的测试区间');
      const report=parseExportPerformance(JSON.parse(await file.text()),side==='a'?'baseline':'current');
      (side==='a'?setA:setB)(report);setError('');setSelected(undefined);
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  };
  const save=async(report:ExportPerformanceReport)=>{
    try {
      const name=`mh-export-performance-${report.id}`;
      const destination=supportsExportFilePicker()?await chooseExportFile('json',name):undefined;
      if(destination===null)return;
      const blob=new Blob([JSON.stringify(report)],{type:'application/json'});
      if(destination){await destination.write(blob,new AbortController().signal);return;}
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download=`${name}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
  };
  const issues=a&&b?exportReportIssues(a,b):[];
  const incomplete=b&&b.status==='completed'&&exportReportIssues(b,b).includes('报告未完成或逐帧采集不完整');
  const stats=useMemo(()=>b?summarizeSamples(b.frames.flatMap(f=>f.totalMs===undefined?[]:[f.totalMs])):null,[b]);
  const points=useMemo(()=>[a,b].map((report,index)=>({report,side:index===0?'a':'b',rows:chartFrames(report?.frames??[],metric)})),[a,b,metric]);
  const all=points.flatMap(c=>c.rows);
  const from=all.reduce((n,r)=>Math.min(n,r.time),Infinity),to=all.reduce((n,r)=>Math.max(n,r.time),0);
  const peak=all.reduce((n,r)=>Math.max(n,Number(r[metric as keyof ExportFrameMetrics])||0),1);
  const stages=[...new Set([...Object.keys(a?.stages??{}),...Object.keys(b?.stages??{})])];
  const current=b??a, sound=b?.request.format==='wav';
  const timingNote=current?.request.format==='wav'?'WAV 记录混音和文件写入耗时，无画面帧。'
    :current?.environment.exportPipeline==='native'?'图像逐帧写入文件，单帧耗时包含写入等待。'
    :current?.environment.exportPipeline==='native-ffmpeg'?'本机单帧处理统计至提交给编码器；音频混音单独记录。'
    :'单帧处理统计至视频提交及对应音频处理完成，编码产出来自独立回调。';
  return <div className="studio-perf-export" data-testid="export-performance-panel">
    <div className="studio-perf-toolbar"><div><h3>{text('导出采集')}</h3><p>{text('保存每次导出的数据，优化后导入旧报告进行对比。')}</p></div><div className="studio-perf-actions"><Button data-telemetry-id="performance.export.save" variant="outline" disabled={!b} onClick={()=>{if(b)void save(b);}}><Download size={13}/>{text('保存报告')}</Button>{service.openExport&&<Button data-telemetry-id="performance.export.open" variant="outline" disabled={task?.locked} onClick={service.openExport}>{text('打开导出')}<ArrowUpRight size={13}/></Button>}</div></div>
    {service.setRecording&&<div className="studio-perf-record"><div><strong>{text('记录导出性能')}</strong><p>{text('开启后，后续正常导出会记录逐帧耗时。本次会话有效。')}</p></div><label><span>{text(service.recording?'已开启':'未开启')}</span><Switch data-telemetry-id="performance.export.record" aria-label={text('记录导出性能')} checked={service.recording??false} disabled={task?.locked} onCheckedChange={service.setRecording}/></label></div>}
    <input data-telemetry-id="performance.export.baseline-file" ref={aFile} className="sr-only" aria-label={text('导入基线报告')} type="file" accept=".json,application/json" onChange={e=>{void load(e.target.files?.[0],'a');e.target.value='';}}/>
    <input data-telemetry-id="performance.export.comparison-file" ref={bFile} className="sr-only" aria-label={text('导入对照报告')} type="file" accept=".json,application/json" onChange={e=>{void load(e.target.files?.[0],'b');e.target.value='';}}/>
    {task?.recordPerformance&&task.locked&&<p className="studio-perf-status" role="status">{text('正在记录本次导出。完成或取消后可查看报告。')}</p>}
    {error&&<p className="studio-perf-alert" role="alert">{text(error)}</p>}
    <div className="studio-perf-report-grid">{points.map((c,index)=><article className="studio-perf-report-card" key={c.side}>
      <header><span><i className="studio-perf-dot" data-side={index===0?'a':'b'}/>{text(index===0?'A · 基线报告':'B · 本次 / 对照')}</span><div className="studio-perf-actions"><Button data-telemetry-id={index===0?"performance.export.import-baseline":"performance.export.import-comparison"} variant="ghost" onClick={()=>(index===0?aFile:bFile).current?.click()} aria-label={text(index===0?'选择基线报告文件':'选择对照报告文件')}><Upload size={12}/>{text(c.report?'替换':'导入')}</Button>{index===0&&a&&<Button data-telemetry-id="performance.export.remove-baseline" variant="ghost" size="icon" aria-label={text('移除基线')} onClick={()=>setA(undefined)}><Trash2 size={12}/></Button>}</div></header>
      <strong>{c.report?String(c.report.context.project??text('工程')):text(index===0?'选择优化前的报告':'等待本次导出结果')}</strong>
      <p>{c.report?[(c.report.request.format==='wav'?'WAV · 48 kHz · 24 bit':`${c.report.request.width} × ${c.report.request.height} · ${c.report.request.fps} FPS`),`${c.report.request.start}–${c.report.request.start+c.report.request.duration} s`].join(' · ') : text(index===0?'导入之前保存的 JSON 文件。':'开启采集并导出，或导入另一份报告。')}</p>
      {c.report&&<p>{text(statusLabel[c.report.status]??c.report.status)} · {c.report.request.format==='wav'?text('WAV 混音'):text('{0}/{1} 帧',[c.report.frames.length,c.report.expectedFrames])} · CLI {String(c.report.environment.cli??'—')}<br/>{text('构建 {0}',[String(c.report.environment.exportBuild??c.report.environment.cliBuild??text('未记录')).slice(0,12)])}</p>}
      {c.report?.diagnosticError&&<p className="studio-perf-alert" role="alert">{text('采集异常：{0}',[text(c.report.diagnosticError)])}</p>}
      {c.report?.error&&<p className="studio-perf-alert" role="alert">{text('导出异常：{0}',[text(c.report.error)])}</p>}
    </article>)}</div>
    {incomplete&&<p className="studio-perf-alert" role="alert">{text('本次逐帧记录不完整，请重新采样。已收到的数据仍可保存。')}</p>}
    {issues.length>0&&<div className="studio-perf-alert" role="alert">{text('以下条件影响可比性，暂不计算加速百分比：{0}',[issues.map(issue=>text(issue)).join(locale==='en'?'; ':'；')])}</div>}
    {!a&&!b&&<PerformanceEmpty title={text('还没有导出记录')}>{text('开启采集后，使用正常的导出流程。回到这里查看每帧耗时和阶段明细，保存 JSON 留作下次对比。')}</PerformanceEmpty>}
    {b&&<div className="studio-perf-metrics" data-testid="export-performance-summary">
      <MetricCard label={text('总耗时')} value={b.totalMs===undefined?'—':(b.totalMs/1000).toFixed(2)} unit="s" detail={text('包含准备、生成与清理')}/>
      {sound?<MetricCard label={text('音频混音')} value={ms(b.stages.audioMixMs)} detail={text('选区混音 · 48 kHz · 24 位立体声 PCM')}/>:<>
      <MetricCard label={text('平均导出速度')} value={b.status==='completed'&&b.totalMs?(b.expectedFrames/(b.totalMs/1000)).toFixed(1):'—'} unit={text('帧/s')} detail={text('{0} 帧 · {1} 秒片段',[b.expectedFrames,b.request.duration])}/>
      <MetricCard label={text('首帧截图')} value={b.stages.firstCaptureMs===undefined?'—':(b.stages.firstCaptureMs/1000).toFixed(2)} unit="s" detail={text('从请求至首帧截图就绪')}/>
      <MetricCard label={text('逐帧耗时 P95')} value={stats?.p95Ms==null?'—':stats.p95Ms.toFixed(1)} unit="ms" detail={text('中位数 {0}',[ms(stats?.p50Ms??undefined)])}/></>}
    </div>}
    {a&&b&&issues.length===0&&<div className="studio-perf-improvement" data-testid="export-performance-comparison"><span>{text(b.totalMs!<=a.totalMs!?'耗时减少':'耗时增加')} <strong>{(Math.abs(b.totalMs!-a.totalMs!)/a.totalMs!*100).toFixed(1)}%</strong></span><span className="studio-perf-note">A {seconds(a.totalMs)} → B {seconds(b.totalMs)}</span></div>}
    {Boolean(a?.frames.length||b?.frames.length)&&<section className="studio-perf-section">
      <div className="studio-perf-section-header"><h3>{text('逐帧耗时')}</h3><Select value={metric} onValueChange={setMetric}><SelectTrigger data-telemetry-id="performance.export.metric" aria-label={text('逐帧指标')}><SelectValue/></SelectTrigger><SelectContent>{['totalMs','prepareMs','captureMs','hostCaptureMs','decodeMs','queueWaitMs','submitMs','encodeLatencyMs','audioMs'].map(key=><SelectItem data-telemetry-id="performance.export.metric-option" key={key} value={key}>{text(labels[key]!)}</SelectItem>)}</SelectContent></Select></div>
      {all.length===0?<p className="studio-perf-chart-detail">{text('这份报告没有采集所选指标。')}</p>:<svg viewBox="0 0 800 220" role="img" aria-label={text('逐帧耗时对比曲线')} className="studio-perf-chart" onMouseMove={e=>{
        const bounds=e.currentTarget.getBoundingClientRect(),time=from+Math.max(0,Math.min(1,((e.clientX-bounds.left)/bounds.width*800-58)/720))*(to-from);
        const rows=b?.frames??a?.frames??[];
        if(rows.length)setSelected(rows.reduce((best,r)=>Math.abs(r.time-time)<Math.abs(best.time-time)?r:best,rows[0]));
      }}>
        {[0,.5,1].map(ratio=><g key={ratio}><path d={`M58 ${184-ratio*150}H778`} fill="none" stroke="currentColor" opacity=".14" strokeDasharray={ratio?'3 4':undefined}/><text x="47" y={188-ratio*150} textAnchor="end" fontSize="10" fill="currentColor">{(peak*ratio).toFixed(0)}</text></g>)}
        <text x="20" y="19" fontSize="10" fill="currentColor">ms</text>
        {[0,.5,1].map(ratio=><text key={ratio} x={58+ratio*720} y="207" textAnchor={ratio===0?'start':ratio===1?'end':'middle'} fontSize="10" fill="currentColor">{(from+(to-from)*ratio).toFixed(2)} s</text>)}
        {points.map((c,index)=><polyline key={c.side} className={index===0?'baseline':'current'} fill="none" strokeWidth="1.7" points={c.rows.map(r=>`${58+(r.time-from)/Math.max(.001,to-from)*720},${184-Number(r[metric as keyof ExportFrameMetrics])/peak*150}`).join(' ')}/>)}
      </svg>}
      <div className="studio-perf-chart-detail">{selected?<><b>{text('第 {0} 帧 · {1} s',[selected.index+1,selected.time.toFixed(3)])}</b>　{text('处理 {0} · 截图 {1} · 解码 {2} · 编码延迟 {3}',[ms(selected.totalMs),ms(selected.captureMs),ms(selected.decodeMs),ms(selected.encodeLatencyMs)])}<br/>{text('采样起点后：开始 {0} / 图像就绪 {1} / 编码产出 {2} · PNG {3} B · 编码包 {4} B',[ms(selected.startMs),ms(selected.imageReadyMs),ms(selected.encodedAtMs),selected.pngBytes??'—',selected.encodedBytes??'—'])}{selected.workerIndex!==undefined?' · '+text('渲染页面 {0}',[selected.workerIndex+1]):''}{selected.keyFrame?' · '+text('关键帧'):''}</>:<>{text('移动鼠标查看帧明细。')} <span>{text('A · 基线 / B · 对照')}</span></>}</div>
    </section>}
    {b&&b.frames.length>0&&<details className="studio-perf-details"><summary>{text('最慢的 10 帧')}</summary><div className="studio-perf-actions">{b.frames.filter(f=>f.totalMs!==undefined).sort((a,b)=>b.totalMs!-a.totalMs!).slice(0,10).map(f=><Button data-telemetry-id="performance.export.select-slow-frame" key={f.index} variant="outline" onClick={()=>setSelected(f)}>#{f.index+1} · {f.time.toFixed(2)}s · {ms(f.totalMs)}</Button>)}</div></details>}
    {stages.length>0&&<details className="studio-perf-details"><summary>{text('阶段耗时')}</summary><div className="studio-perf-table-wrap"><table className="studio-perf-table"><thead><tr><th>{text('阶段')}</th><th>{text('A · 基线')}</th><th>{text('B · 对照')}</th></tr></thead><tbody>{stages.map(key=><tr key={key}><td>{text(labels[key]??key)}</td><td>{ms(a?.stages[key])}</td><td>{ms(b?.stages[key])}</td></tr>)}</tbody></table></div></details>}
    {b&&<details className="studio-perf-details"><summary>{text('运行环境与编码配置')}</summary><pre>{JSON.stringify({environment:b.environment,encoder:b.encoder,outputBytes:b.outputBytes},null,2)}</pre></details>}
    {current&&<p className="studio-perf-note">{text(timingNote)}{' '}{text('耗时不含浏览器下载和文件选择；并行或嵌套的阶段不能相加。')}</p>}
  </div>;
}
