import { describe, expect, it, vi } from "vitest";
import type { ParameterSchema } from "@motionharness/sdk";
import { parameterPresentation } from "../src/lib/parameter-labels.js";
import { parameterVisible } from "../src/studio/parameter-visibility.js";
import { pasteTableCells } from "../src/studio/table-paste.js";
import { defaultStudioTheme, studioThemeKey } from "../src/lib/theme.js";
import { studioPresentation } from "../src/studio/presentation.js";
import { waitForFrameCommit } from "../src/studio/frame-commit.js";
import { containsProjectTime, representativeTime } from "../src/studio/project-time-interval.js";
import { requestProjectDownload } from "../src/studio/project-download.js";
import { editStandardAudioTime } from "../src/standard/audio-edit.js";

describe("parameter-labels", () => {
it('uses opt-in labels without rewriting author content, option values or source metadata',()=>{
 const parameter:ParameterSchema={kind:'select',label:'类型',labelTranslations:{en:'Type'},default:'rectangle',options:[{label:'矩形',labelTranslations:{en:'Rectangle'},value:'rectangle'},{label:'作者原文',value:'custom'}]};
 const original=structuredClone(parameter);const displayed=parameterPresentation(parameter,'en');
 expect(displayed.label).toBe('Type');expect(displayed.options).toEqual([{label:'Rectangle',labelTranslations:{en:'Rectangle'},value:'rectangle'},{label:'作者原文',value:'custom'}]);
 expect(displayed.default).toBe('rectangle');expect(parameter).toEqual(original);
 expect(parameterPresentation(parameter,'zh-CN').label).toBe('类型');
 expect(parameterPresentation({kind:'text',label:'颜色',default:'文字'},'en')).toEqual({kind:'text',label:'颜色',default:'文字'});
});
it('localizes declared table columns while keeping their stable keys and defaults',()=>{
 const value:ParameterSchema={kind:'table',label:'Data',columns:{title:{kind:'text',label:'标题',labelTranslations:{en:'Title'},default:'标题'}},identity:'title'};
 const result=parameterPresentation(value,'en');expect(result.columns?.title.label).toBe('Title');expect(result.columns?.title.default).toBe('标题');expect(result.identity).toBe('title');expect(value.columns?.title.label).toBe('标题');
});
});

describe("parameter-visibility", () => {
it('requires every declared condition without mutating hidden values',()=>{
 const field={kind:'number' as const,label:'Count',visibleWhen:{kind:['text'],source:['counter']}},values={kind:'rectangle',source:'counter',count:42};
 expect(parameterVisible(field,values)).toBe(false);expect(values.count).toBe(42);
 expect(parameterVisible(field,{...values,kind:'text'})).toBe(true);expect(parameterVisible({...field,visibleWhen:undefined},{})).toBe(true);
});
});

describe("table-paste", () => {
const parameter:ParameterSchema={kind:"table",label:"表格",identity:"key",columns:{key:{kind:"text",label:"标识"},value:{kind:"number",label:"数值"},enabled:{kind:"boolean",label:"显示"}}};
const rows=[{id:"one",values:{key:"a",value:1,enabled:true}},{id:"two",values:{key:"b",value:2,enabled:false}}];
it("replaces a rectangle without touching identities, other columns or original input",()=>{
 expect(pasteTableCells(rows,parameter,0,1,"3\tfalse\r\n4\tTRUE")).toEqual([{key:"a",value:3,enabled:false},{key:"b",value:4,enabled:true}]);
 expect(rows[0].values.value).toBe(1);
 expect(pasteTableCells(rows,parameter,0,0,'"line1\nline2"')[0].key).toBe("line1\nline2");
});
it("rejects malformed, out-of-bounds and invalid typed rectangles before any write",()=>{
 for(const text of ["3\ttrue\n4","3\ttrue\n4\tfalse\n5\ttrue","3\ttrue\nNaN\tfalse","3\ttrue\n4\tmaybe"])expect(()=>pasteTableCells(rows,parameter,0,1,text)).toThrow();
 expect(rows.map(row=>row.values.value)).toEqual([1,2]);
});
});

describe("theme", () => {
it('defaults to the existing dark theme when no preference was saved',()=>{
 expect(defaultStudioTheme).toBe('dark');
 expect(studioThemeKey).toBe('mh.studio.theme');
});
});

describe("presentation", () => {
it('distinguishes saved data from old/failed/preparing previews and export pause',()=>{
 const target={buildId:'b',generation:'2',revision:3,time:1},base={target,save:{phase:'saved',pending:0,savedRevision:3} as const,locked:false,sourceCurrent:true,displayed:{...target,draft:false}};
 expect(studioPresentation(base)).toMatchObject({saveLabel:'已保存',previewPhase:'ready'});
 expect(studioPresentation({...base,displayed:{...base.displayed,revision:2}})).toMatchObject({savePhase:'saved',previewPhase:'pending'});
 expect(studioPresentation({...base,save:{...base.save,savedRevision:4}})).toMatchObject({previewPhase:'pending'});
 expect(studioPresentation({...base,requested:{generation:'3',revision:3}})).toMatchObject({previewPhase:'pending'});
 expect(studioPresentation({...base,frameError:'failed'})).toMatchObject({savePhase:'saved',previewPhase:'error'});
 expect(studioPresentation({...base,sourceCurrent:false})).toMatchObject({previewPhase:'source-stale'});
 expect(studioPresentation({...base,preparing:true})).toMatchObject({previewPhase:'preparing'});
 expect(studioPresentation({...base,draft:true})).toMatchObject({saveLabel:'未保存',previewPhase:'draft'});
 expect(studioPresentation({...base,locked:true})).toMatchObject({previewPhase:'paused'});
 expect(studioPresentation({...base,documentConflict:{message:'External changes'}})).toMatchObject({savePhase:'conflict',saveError:'External changes'});
});
});

describe("frame-commit", () => {
const target={buildId:'b',generation:'2',revision:3,time:1.125};
it('requires the saved target frame rather than only the selected transport time',async()=>{
  const wait=waitForFrameCommit(target,Date.now()+5000),done=vi.fn();void wait.promise.then(done);
  wait.update({...target,displayed:{...target,time:0}});await Promise.resolve();expect(done).not.toHaveBeenCalled();
  wait.update({...target,displayed:{...target,draft:true}});await Promise.resolve();expect(done).not.toHaveBeenCalled();
  wait.update({...target,displayed:target});await wait.promise;expect(done).toHaveBeenCalledOnce();
});
it.each([
  {time:2}, {generation:'3'}, {revision:4}, {buildId:'other'}, {playing:true}, {locked:true}, {sourceCurrent:false}, {error:'Frame failed'},
])('rejects invalidated or failed frame work: %j',async change=>{
  const wait=waitForFrameCommit(target,Date.now()+5000);const result=expect(wait.promise).rejects.toThrow();wait.update({...target,...change});await result;
});
it('bounds stalled work and cancels detached or replaced commands',async()=>{
  vi.useFakeTimers();const wait=waitForFrameCommit(target,Date.now()+2000);const result=expect(wait.promise).rejects.toThrow('timed out');await vi.advanceTimersByTimeAsync(1400);await result;
  const replacement=waitForFrameCommit(target,Date.now()+5000);const cancelled=expect(replacement.promise).rejects.toThrow('cancelled');replacement.cancel();await cancelled;
});
});

describe("project-time-interval", () => {
it('keeps open edges excluded even when closed edges accept rounding tolerance',()=>{
 const range={start:1,end:2,startInclusive:false};
 expect(containsProjectTime(range,1,1e-9)).toBe(false);
 expect(containsProjectTime(range,1-5e-10,1e-9)).toBe(false);
 expect(containsProjectTime(range,2+5e-10)).toBe(false);
 expect(containsProjectTime(range,2+5e-10,1e-9)).toBe(true);
 expect(containsProjectTime({...range,endInclusive:false},2,1e-9)).toBe(false);
 expect(containsProjectTime(range,representativeTime(range))).toBe(true);
 expect(representativeTime({start:1,end:1})).toBe(1);
});
});

describe("project-download", () => {
it("returns the exact downloaded bytes and makes one request",async()=>{
 const bytes=new Uint8Array([80,75,3,4,9,8]),fetcher=vi.fn(async()=>new Response(bytes));
 const blob=await requestProjectDownload('/api/project/download',fetcher as typeof fetch);
 expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);expect(fetcher).toHaveBeenCalledOnce();
});
it("does not convert server errors or empty responses into project downloads",async()=>{
 await expect(requestProjectDownload('/api/project/download',(async()=>new Response(JSON.stringify({error:'Work changed'}),{status:409})) as typeof fetch)).rejects.toThrow('Work changed');
 await expect(requestProjectDownload('/api/project/download',(async()=>new Response('<html>error</html>',{status:500})) as typeof fetch)).rejects.toThrow('工程导出失败');
 await expect(requestProjectDownload('/api/project/download',(async()=>new Response('')) as typeof fetch)).rejects.toThrow('为空');
});
});

describe("standard-audio-edit", () => {
it('moves only the chosen reference start and preserves source offset and length',()=>{
 const track={src:'hit.wav',start:2,offset:1,duration:3,volume:-6,fadeIn:.25};
 expect(editStandardAudioTime(track,8,30,'move',2)).toEqual({start:4});
 expect(track).toEqual({src:'hit.wav',start:2,offset:1,duration:3,volume:-6,fadeIn:.25});
});
it('trims the left side in source seconds and extends only into available source',()=>{
 const track={src:'hit.wav',start:2,offset:1,duration:3};
 expect(editStandardAudioTime(track,8,30,'start',.5)).toEqual({start:2.5,offset:1.5,duration:2.5});
 expect(editStandardAudioTime(track,8,30,'start',-4)).toEqual({start:1,offset:0,duration:4});
 expect(editStandardAudioTime(track,8,30,'end',10)).toEqual({duration:7});
 expect(editStandardAudioTime({...track,loop:true},8,30,'end',10)).toEqual({duration:13});
});
it('keeps a tail beyond the project boundary when trimming or making a round trip',()=>{
 const track={src:'hit.wav',start:8,offset:0,duration:6};
 expect(editStandardAudioTime(track,12,10,'start',0)).toEqual({});
 expect(editStandardAudioTime(track,12,10,'end',0)).toEqual({});
 expect(editStandardAudioTime(track,12,10,'start',.5)).toEqual({start:8.5,offset:.5,duration:5.5});
 expect(editStandardAudioTime(track,12,10,'end',-.5)).toEqual({duration:5.5});
 expect(editStandardAudioTime({src:'hit.wav',start:8,offset:2},12,10,'start',.5)).toEqual({start:8.5,offset:2.5,duration:9.5});
});
it('preserves configured silent tails and looping lengths independently of the viewport',()=>{
 const track={src:'hit.wav',start:8,offset:1,duration:6};
 expect(editStandardAudioTime(track,3,10,'start',.5)).toEqual({start:8.5,offset:1.5,duration:5.5});
 expect(editStandardAudioTime({...track,loop:true},3,10,'end',-.5)).toEqual({duration:5.5});
 expect(editStandardAudioTime({...track,loop:true},3,10,'end',0)).toEqual({});
 expect(editStandardAudioTime(track,3,10,'end',-.5)).toEqual({duration:1.5});
 expect(editStandardAudioTime(track,3,10,'end',.5)).toEqual({});
});
});
