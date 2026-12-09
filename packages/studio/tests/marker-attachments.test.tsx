// @vitest-environment jsdom
import {createRef} from 'react';
import {act,cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,type AssetReference,type MarkerAttachment} from '@motionharness/sdk';
import {UiProvider} from '@motionharness/ui/provider';
import {createCompositionDocument} from '@motionharness/core/composition';
import {editCompositionMarkers,listCompositionMarkers} from '@motionharness/core/composition-markers';
import {MarkerDetails,type MarkerDetailsHandle} from '../src/components/timeline/MarkerDetails.js';
import {captureMarkerAttachment,prepareMarkerAttachment,type MarkerFrameCapture} from '../src/studio/marker-attachments.js';

vi.mock('../src/studio/marker-attachments.js',async importOriginal=>({...await importOriginal<typeof import('../src/studio/marker-attachments.js')>(),prepareMarkerAttachment:vi.fn(),captureMarkerAttachment:vi.fn()}));
const schema=discoverComposition(defineComposition({id:'marker-images',component:defineComponent({id:'scene',parameters:{},component:()=>null}),width:200,height:100,fps:30,duration:3}));
const reference:AssetReference<'image'>={$asset:'a'.repeat(64),kind:'image',name:'reference.png'};
const draft={file:new File(['image'],'reference.png'),kind:'image' as const,url:'blob:reference',thumbnail:'data:image/png;base64,aW1hZ2U='};
const frame=new File(['jpeg'],'marked-frame-1s.jpg',{type:'image/jpeg'});
beforeEach(()=>{
 vi.mocked(captureMarkerAttachment).mockReset().mockImplementation(async(capture,time,_anchor,signal)=>{
  try{await capture(time,signal!);return frame;}catch{return undefined;}
 });
 vi.mocked(prepareMarkerAttachment).mockReset().mockImplementation(async file=>({...draft,file}));vi.stubGlobal('URL',class extends URL{static revokeObjectURL=vi.fn();});vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function fixture(attachments?:readonly MarkerAttachment[]){
 const initial=createCompositionDocument(schema);
 return editCompositionMarkers(initial,schema,{operation:'upsert',expectedRevision:0,markers:[{id:'canvas',label:'Canvas',timeSpace:'project',start:1,anchor:{x:30,y:20},notes:'Keep this text',attachments}]});
}
function setup(options:{attachments?:readonly MarkerAttachment[];screenshot?:typeof reference;fail?:boolean;captureFrame?:MarkerFrameCapture;created?:boolean}={}){
 let document=fixture(options.attachments),fail=Boolean(options.fail);const close=vi.fn(),ref=createRef<MarkerDetailsHandle>();
 if(options.screenshot)document.timeMarkers!.canvas.screenshot=options.screenshot;
 const command=vi.fn(async(_route:string,body:Record<string,unknown>)=>{
  if(fail){fail=false;throw Error('Upload failed');}
  const {files,...metadata}=body;
  const updates=structuredClone(metadata) as any;
  if(files){
   const originals=files as File[];
   const stored=(entry:MarkerAttachment|{upload:number;name:string}):MarkerAttachment=>{
    if(!('upload' in entry))return entry;
    const file=originals[entry.upload];
    return file.name.endsWith('.docx')?{$asset:'b'.repeat(64),kind:'file',name:entry.name}:{...reference,name:entry.name};
   };
   for(const update of updates.markers){
    if(update.attachments)update.attachments=update.attachments.map(stored);
    if(update.screenshot)update.screenshot=stored(update.screenshot);
   }
  }
  document=editCompositionMarkers(document,schema,updates);return {document};
 });
 const marker=listCompositionMarkers(document,schema)[0],creation=options.created?{marker,saving:false,save:async()=>document}:undefined;
 const ui=render(<UiProvider><MarkerDetails ref={ref} document={document} schema={schema} marker={marker} creation={creation} types={{}} revision={document.revision} locked={false} close={close} select={vi.fn()} command={command} assetUrl={image=>`/assets/${image.$asset}`} captureFrame={options.captureFrame}/></UiProvider>);
 return {ui,command,close,ref,document:()=>document};
}

it.each(['paste','drop','picker'])('adds a reference via %s above a plain textarea and saves text and image together',async method=>{
 const {ui,command,close,document}=setup(),file=new File(['image'],'reference.png',{type:'image/png'}),comment=ui.getByRole('textbox',{name:'AI 标记评论'});
 if(method==='paste')fireEvent.paste(comment,{clipboardData:{files:[file]}});
 else if(method==='drop')fireEvent.drop(comment,{dataTransfer:{files:[file]}});
 else fireEvent.change(ui.getByLabelText('选择标注附件'),{target:{files:[file]}});
 const image=await ui.findByRole('button',{name:'预览图 1'});
 expect(comment.tagName).toBe('TEXTAREA');expect((comment as HTMLTextAreaElement).value).toBe('Keep this text');
 expect(image.compareDocumentPosition(comment)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();expect(command).not.toHaveBeenCalled();
 fireEvent.change(comment,{target:{value:'Use the color in image 1'}});fireEvent.click(ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(document().timeMarkers!.canvas).toMatchObject({notes:'Use the color in image 1',attachments:[reference]});
 expect(command.mock.calls[0][1]).toMatchObject({markers:[{attachments:[{upload:0,name:file.name}]}],files:[file]});
});

it.each(['paste','drop','picker'])('adds an ordinary file via %s with a name and size',async method=>{
 const reference:MarkerAttachment={$asset:'b'.repeat(64),kind:'file',name:'brief.docx'};
 vi.mocked(prepareMarkerAttachment).mockImplementation(async file=>({file,kind:'file'}));
 const {ui,document,close,command}=setup(),file=new File(['document'],'brief.docx'),comment=ui.getByRole('textbox');
 if(method==='paste')fireEvent.paste(comment,{clipboardData:{files:[file]}});
 else if(method==='drop')fireEvent.drop(comment,{dataTransfer:{files:[file]}});
 else fireEvent.change(ui.getByLabelText('选择标注附件'),{target:{files:[file]}});
 await ui.findByText('brief.docx');expect(ui.getByText('附件 1 · 8 B')).toBeTruthy();
 expect(ui.container.querySelector('img,iframe,object')).toBeNull();
 expect(ui.getByLabelText('选择标注附件').getAttribute('accept')).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(document().timeMarkers!.canvas.attachments).toEqual([reference]);expect(command.mock.calls[0][1].files).toEqual([file]);
});

it('preserves the image and comment when saving fails and allows retry',async()=>{
 const {ui,close,command,document}=setup({fail:true});
 fireEvent.paste(ui.getByRole('textbox'),{clipboardData:{files:[new File(['image'],'reference.png')]}});
 await ui.findByRole('button',{name:'移除附件 1'});fireEvent.click(ui.getByRole('button',{name:'保存'}));
 await ui.findByRole('alert');expect(close).not.toHaveBeenCalled();expect(document().timeMarkers!.canvas.attachments).toBeUndefined();
 expect((ui.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Keep this text');expect(ui.getByRole('button',{name:'预览图 1'})).toBeTruthy();
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());expect(command).toHaveBeenCalledTimes(2);expect(document().timeMarkers!.canvas.attachments).toEqual([reference]);
});

it('waits for image preparation when the editor is dismissed',async()=>{
 let resolve!:(value:typeof draft)=>void;vi.mocked(prepareMarkerAttachment).mockImplementation(()=>new Promise(done=>{resolve=done;}));
 const {ui,ref,command}=setup();fireEvent.paste(ui.getByRole('textbox'),{clipboardData:{files:[new File(['image'],'reference.png')]}});
 await waitFor(()=>expect(prepareMarkerAttachment).toHaveBeenCalled());
 let save!:Promise<boolean>;act(()=>{save=ref.current!.save(false);});expect(command).not.toHaveBeenCalled();
 await act(async()=>{resolve(draft);expect(await save).toBe(true);});expect(command.mock.calls[0][1].files).toEqual([draft.file]);
});

it('blocks incomplete image requests after a preparation failure until retry or cancellation',async()=>{
 vi.mocked(prepareMarkerAttachment).mockRejectedValueOnce(Error('Image could not be read'));
 const {ui,ref,command}=setup();fireEvent.paste(ui.getByRole('textbox'),{clipboardData:{files:[new File(['image'],'reference.png')]}});
 await ui.findByRole('alert');expect(await ref.current!.save(false)).toBe(false);expect(command).not.toHaveBeenCalled();
 fireEvent.click(ui.getByRole('button',{name:'重试'}));await ui.findByRole('button',{name:'预览图 1'});
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(command).toHaveBeenCalledTimes(1));
});

it('clears a saved image without changing text or adding render content',async()=>{
 const {ui,document,close}=setup({attachments:[reference]});const instances=structuredClone(document().instances);
 fireEvent.click(ui.getByRole('button',{name:'移除附件 1'}));fireEvent.click(ui.getByRole('button',{name:'保存'}));
 await waitFor(()=>expect(close).toHaveBeenCalled());expect(document().timeMarkers!.canvas.attachments).toBeUndefined();expect(document().instances).toEqual(instances);expect(document().timeMarkers!.canvas.notes).toBe('Keep this text');
});

it('releases removed image previews immediately and remaining previews when closed',async()=>{
 const second={...draft,url:'blob:second',file:new File(['b'],'second.png')};
 vi.mocked(prepareMarkerAttachment).mockResolvedValueOnce(draft).mockResolvedValueOnce(second);
 const {ui}=setup();
 fireEvent.paste(ui.getByRole('textbox'),{clipboardData:{files:[new File(['a'],'first.png'),new File(['b'],'second.png')]}});
 await ui.findByRole('button',{name:'移除附件 2'});
 fireEvent.click(ui.getByRole('button',{name:'移除附件 1'}));
 expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:reference');
 ui.unmount();
 expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([['blob:reference'],['blob:second']]);
});

it('only includes canvas object information after the user opts in',async()=>{
 const {ui,document,close}=setup(),checkbox=ui.getByRole('checkbox',{name:'关联对象'});
 expect(checkbox.getAttribute('aria-checked')).toBe('false');expect(document().timeMarkers!.canvas.target).toBeUndefined();
 fireEvent.click(checkbox);fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(document().timeMarkers!.canvas.target).toEqual({kind:'instance',instanceId:document().rootInstanceId});expect(document().timeMarkers!.canvas.context).toBeTruthy();
});

it.each(['retry','cancel'])('keeps earlier failed batches pending after later success until explicit %s',async resolution=>{
 const first=new File(['a'],'first.txt'),second=new File(['b'],'second.txt'),good=new File(['c'],'good.png');
 vi.mocked(prepareMarkerAttachment).mockRejectedValueOnce(Error('First read failed')).mockRejectedValueOnce(Error('Second read failed'));
 const {ui,ref,command,document}=setup();
 const comment=ui.getByRole('textbox');fireEvent.change(comment,{target:{value:'Use all references'}});
 fireEvent.paste(comment,{clipboardData:{files:[first]}});await ui.findByRole('alert');
 fireEvent.paste(comment,{clipboardData:{files:[second]}});await waitFor(()=>expect(prepareMarkerAttachment).toHaveBeenCalledTimes(2));
 await waitFor(()=>expect(ui.queryByText('正在准备附件…')).toBeNull());
 fireEvent.paste(comment,{clipboardData:{files:[good]}});await ui.findByRole('button',{name:'预览图 1'});
 expect(ui.getByRole('alert')).toBeTruthy();expect(await ref.current!.save(false)).toBe(false);expect(command).not.toHaveBeenCalled();
 expect((comment as HTMLTextAreaElement).value).toBe('Use all references');
 if(resolution==='retry'){
  fireEvent.click(ui.getByRole('button',{name:'重试'}));await ui.findByRole('button',{name:'预览图 3'});
  expect(vi.mocked(prepareMarkerAttachment).mock.calls.map(call=>call[0])).toEqual([first,second,good,first,second]);
 }else fireEvent.click(ui.getByRole('button',{name:'取消添加'}));
 await waitFor(()=>expect(ui.queryByRole('alert')).toBeNull());
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(command).toHaveBeenCalledTimes(1));
 expect(document().timeMarkers!.canvas.notes).toBe('Use all references');
 expect(document().timeMarkers!.canvas.attachments).toHaveLength(resolution==='retry'?3:1);
});

it.each([0,6])('saves hidden frame context independently of %i existing user attachments',async count=>{
 const attachments=Array.from({length:count},()=>reference);
 const image=new Blob(['raw']);
 const captureFrame=vi.fn<MarkerFrameCapture>(async()=>({image,width:200}));
 const {ui,command,close,document}=setup({captureFrame,created:true,attachments});
 await waitFor(()=>expect(captureMarkerAttachment).toHaveBeenCalled());
 await waitFor(()=>expect((ui.getByRole('button',{name:'保存'}) as HTMLButtonElement).disabled).toBe(false));
 expect(ui.container.querySelectorAll('.studio-marker-images > *')).toHaveLength(attachments.length);expect(ui.queryByText('正在准备附件…')).toBeNull();
 expect(captureFrame).toHaveBeenCalledWith(1,expect.any(AbortSignal));
 expect(captureMarkerAttachment).toHaveBeenCalledWith(captureFrame,1,{x:30,y:20},expect.any(AbortSignal),undefined,undefined);
 expect(prepareMarkerAttachment).not.toHaveBeenCalled();
 fireEvent.change(ui.getByRole('textbox'),{target:{value:'Make this text larger'}});
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(document().timeMarkers!.canvas).toMatchObject({notes:'Make this text larger',screenshot:{...reference,name:frame.name}});
 expect(document().timeMarkers!.canvas.attachments).toEqual(attachments);
 expect(command.mock.calls[0][1].files).toEqual([frame]);
 ui.unmount();
 const reopened=setup({screenshot:reference});
 expect(reopened.ui.queryByLabelText('参考附件')).toBeNull();
 fireEvent.change(reopened.ui.getByRole('textbox'),{target:{value:'Updated after reopening'}});
 fireEvent.click(reopened.ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(reopened.close).toHaveBeenCalled());
 expect(reopened.document().timeMarkers!.canvas.screenshot).toEqual(reference);
 expect(reopened.document().timeMarkers!.canvas.attachments).toBeUndefined();
});

it('keeps a new marker usable when its frame cannot be captured',async()=>{
 const captureFrame=vi.fn<MarkerFrameCapture>(async()=>{throw Error('Work changed before preview');});
 const {ui,close,document}=setup({captureFrame,created:true}),save=ui.getByRole('button',{name:'保存'}) as HTMLButtonElement;
 await waitFor(()=>expect(save.disabled).toBe(false));
 fireEvent.click(save);await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(ui.queryByRole('alert')).toBeNull();expect(document().timeMarkers!.canvas.attachments).toBeUndefined();
});

it('lets the user keep adding files while only saving waits for the frame',async()=>{
 let deliver=(_value:{image:Blob;width:number})=>{};
 const {ui}=setup({captureFrame:()=>new Promise(resolve=>{deliver=resolve;}),created:true});
 const save=ui.getByRole('button',{name:'保存'}) as HTMLButtonElement;
 await waitFor(()=>expect(save.disabled).toBe(true));
 expect((ui.getByRole('button',{name:'添加附件'}) as HTMLButtonElement).disabled).toBe(false);expect(ui.queryByText('正在准备附件…')).toBeNull();
 await act(async()=>deliver({image:new Blob(['raw']),width:200}));
 await waitFor(()=>expect(save.disabled).toBe(false));expect(ui.queryByLabelText('参考附件')).toBeNull();
});

it('drops the frame when the marker time changes before saving',async()=>{
 const {ui,command,close,document}=setup({captureFrame:async()=>({image:new Blob(['raw']),width:200}),created:true});
 await waitFor(()=>expect((ui.getByRole('button',{name:'保存'}) as HTMLButtonElement).disabled).toBe(false));
 fireEvent.change(ui.getByLabelText('AI 标记时间'),{target:{value:'2'}});
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(document().timeMarkers!.canvas).toMatchObject({start:2});expect(document().timeMarkers!.canvas.attachments).toBeUndefined();
 expect(command.mock.calls[0][1].files).toBeUndefined();
 expect(document().timeMarkers!.canvas.screenshot).toBeUndefined();
});

it('keeps all six user-added attachments numbered from one beside a hidden screenshot',async()=>{
 const {ui,document,close}=setup({screenshot:reference});
 const files=Array.from({length:6},(_,index)=>new File(['image'],`reference-${index}.png`));
 fireEvent.paste(ui.getByRole('textbox'),{clipboardData:{files}});
 await ui.findByRole('button',{name:'预览图 6'});expect(ui.getByRole('button',{name:'预览图 1'})).toBeTruthy();
 expect(ui.queryByRole('alert')).toBeNull();
 fireEvent.click(ui.getByRole('button',{name:'移除附件 1'}));
 fireEvent.click(ui.getByRole('button',{name:'保存'}));await waitFor(()=>expect(close).toHaveBeenCalled());
 expect(document().timeMarkers!.canvas.screenshot).toEqual(reference);
 expect(document().timeMarkers!.canvas.attachments).toHaveLength(5);
});

it('does not capture frames for existing markers',async()=>{
 const captureFrame=vi.fn<MarkerFrameCapture>();setup({captureFrame});
 await act(async()=>{await Promise.resolve();});expect(captureFrame).not.toHaveBeenCalled();
});
