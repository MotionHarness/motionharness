// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {mountStandardStudio} from '../src/standard/index.js';
const mocks=vi.hoisted(()=>({actions:undefined as any,clock:undefined as any,element:undefined as any,state:undefined as any,targets:[] as any[],instances:[] as any[],queries:[] as any[]}));
vi.mock('@motionharness/core/standard-preview',()=>({createStandardPreview:(node:any,_base:any,state:any,callbacks:any,options:any)=>{
 const instance={node,state,callbacks,options,targets:[] as any[],invalidate:vi.fn(),dispose:vi.fn(async()=>{})};mocks.instances.push(instance);
 return {setTarget(target:any){mocks.targets.push(target);instance.targets.push(target);},invalidate:instance.invalidate,dispose:instance.dispose};
}}));
vi.mock('../src/standard/workspace.js',()=>({mountStandardWorkspace:(container:any,_nodes:any,_initial:any,actions:any,runtime:any)=>{
  const element=document.createElement('main');container.append(element);Object.assign(mocks,{actions,clock:runtime.playback,element});
  return {element,update(){},updatePlayback(value:any){element.dataset.playing=String(value.playing);},updateCanvas(){},updatePointSelection(){},dispose(){}};
}}));
afterEach(()=>{window.dispatchEvent(new Event('pagehide'));history.replaceState(null,'','/');localStorage.clear();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();document.head.replaceChildren();document.body.replaceChildren();});
function display(width:number,height:number,dpr=2){vi.stubGlobal('screen',{width,height});vi.stubGlobal('devicePixelRatio',dpr);}
async function mount(){
  vi.useFakeTimers();vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>0);
  display(1512,982);mocks.queries=[];
  vi.stubGlobal('matchMedia',vi.fn((media:string)=>{const query={media,addEventListener:vi.fn(),removeEventListener:vi.fn()};mocks.queries.push(query);return query;}));
  document.head.innerHTML='<meta name="mh-api" content="/api"><meta name="mh-base" content="/base"><meta name="mh-client" content="test">';document.body.innerHTML='<div id="root"></div>';
  const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:320,height:180,duration:4,fps:60} as const;
  mocks.state={projectType:'standard',schema:config,buildId:'b',generation:'1',styles:[],sourceCurrent:true,document:{revision:1,settings:config,audio:[]}};
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>({ok:true,json:async()=>url.endsWith('agent-sync')?{enabled:false,agents:[]}:url.endsWith('studio/report')?{}:mocks.state})));
  mocks.targets=[];mocks.instances=[];await mountStandardStudio({config,buildId:'b'});await vi.advanceTimersByTimeAsync(0);
}
const seek=(time:number)=>mocks.actions.playback({type:'seek',time});
const present=(instance:any,target=instance.targets.at(-1))=>instance.callbacks.presented({...target,id:1,buildId:instance.state.buildId,generation:instance.state.generation});
it('retains a complete scene for certified audio-only edits and fences old frame receipts',async()=>{
 await mount();const first=mocks.instances[0];present(first);
 const old=first.targets.at(-1),targets=mocks.targets.length;
 mocks.state={...mocks.state,standardAudioMutable:true,document:{...mocks.state.document,revision:2,audio:[{src:'tone.wav',start:1}]}};
 await vi.advanceTimersByTimeAsync(400);
 expect(mocks.instances).toHaveLength(1);expect(first.dispose).not.toHaveBeenCalled();
 expect(mocks.targets).toHaveLength(targets);expect(first.invalidate).toHaveBeenCalled();
 expect(mocks.element.dataset.previewCurrent).toBe('true');expect(mocks.element.dataset.previewRevision).toBe('2');
 present(first,old);expect(mocks.element.dataset.previewRevision).toBe('2');
 seek(1);expect(first.targets.at(-1)).toMatchObject({time:1,revision:2});
 present(first);expect(mocks.element.dataset.previewCurrent).toBe('true');
});
it('prepares the current target when an audio edit arrives during an unfinished seek',async()=>{
 await mount();const first=mocks.instances[0];present(first);seek(2);
 const old=first.targets.at(-1);
 mocks.state={...mocks.state,standardAudioMutable:true,document:{...mocks.state.document,revision:2,audio:[{src:'tone.wav',start:1}]}};
 await vi.advanceTimersByTimeAsync(400);
 expect(mocks.instances).toHaveLength(1);expect(first.targets.at(-1)).toMatchObject({time:2,revision:2});
 present(first,old);expect(mocks.element.dataset.previewCurrent).toBe('false');
 present(first);expect(mocks.element.dataset.previewCurrent).toBe('true');
});
it('starts with one scene and retires the whole preview before switching buffering at the current time',async()=>{
 await mount();const first=mocks.instances[0];expect(first.options).toEqual({doubleBuffered:false,drawingPixelRatio:1});
 seek(2.125);present(first);const preference={resolution:1,frameRate:'project',doubleBuffered:true,loopPlayback:true};
 mocks.actions.previewSettings(preference);const replacement=mocks.instances[1];
 expect(first.dispose).toHaveBeenCalledOnce();expect(first.node.isConnected).toBe(false);
 expect(replacement.options).toEqual({doubleBuffered:true,drawingPixelRatio:1});expect(replacement.targets.at(-1).time).toBe(2.125);
 expect(mocks.element.dataset.previewCurrent).toBe('false');present(first);expect(replacement.node.style.opacity).toBe('0');
 present(replacement);expect(mocks.element.dataset.previewCurrent).toBe('true');
 mocks.actions.previewSettings(preference);expect(mocks.instances).toHaveLength(2);
 mocks.actions.previewSettings({...preference,doubleBuffered:false});expect(mocks.instances).toHaveLength(3);
 expect(replacement.dispose).toHaveBeenCalledOnce();expect(mocks.instances[2].options).toEqual({doubleBuffered:false,drawingPixelRatio:1});
 expect(JSON.parse(localStorage.getItem('mh.studio.preview-settings')!).doubleBuffered).toBe(false);
});
it('changes local drawing density without changing project dimensions, time or playback intent',async()=>{
 await mount();seek(1.125);const first=mocks.instances[0];present(first);mocks.actions.playback({type:'play'});
 const before=JSON.stringify(mocks.state.document);
 mocks.actions.previewSettings({resolution:.5,frameRate:15,doubleBuffered:false,loopPlayback:true});
 expect(mocks.instances).toHaveLength(2);const replacement=mocks.instances[1];
 expect(first.dispose).toHaveBeenCalledOnce();expect(replacement.options).toEqual({doubleBuffered:false,drawingPixelRatio:.5});
 expect(replacement.targets.at(-1).time).toBe(1.125);expect(mocks.clock.read().view.playing).toBe(true);
 mocks.actions.previewSettings({resolution:.5,frameRate:8,doubleBuffered:false,loopPlayback:true});
 expect(mocks.instances).toHaveLength(2);expect(JSON.stringify(mocks.state.document)).toBe(before);
 expect(JSON.parse(localStorage.getItem('mh.studio.preview-settings')!)).toEqual({resolution:.5,frameRate:8,doubleBuffered:false,loopPlayback:true});
 present(first);expect(mocks.element.dataset.previewCurrent).toBe('false');
 present(replacement);expect(mocks.element.dataset.previewCurrent).toBe('true');
});
it('keeps the clock immediate and accepts only the current display epoch',async()=>{
 await mount();seek(1);expect(mocks.clock.read().view.time).toBe(1);
 const old=mocks.targets.at(-1);
 seek(2.125);const final=mocks.targets.at(-1);
 expect(final).toMatchObject({time:2.125});expect(final.epoch).toBeGreaterThan(old.epoch);
 present(mocks.instances[0],old);expect(mocks.element.dataset.previewTime).toBe('0');
 present(mocks.instances[0],final);expect(mocks.element.dataset.previewTime).toBe('2.125');
});
it('keeps the preview for ordinary window resizes and monitor zoom changes',async()=>{
 await mount();present(mocks.instances[0]);const targets=mocks.targets.length;
 vi.stubGlobal('innerWidth',900);window.dispatchEvent(new Event('resize'));mocks.actions.setZoom(1.5);
 expect(mocks.instances).toHaveLength(1);expect(mocks.targets).toHaveLength(targets);
});
it('releases the previous picture before loading the new display and ignores retired hosts',async()=>{
 await mount();seek(1.125);const first=mocks.instances[0];present(first);
 display(2560,1440);window.dispatchEvent(new Event('resize'));const second=mocks.instances[1];
 expect(first.node.isConnected).toBe(false);expect(first.dispose).toHaveBeenCalledOnce();expect(second.node.style.opacity).toBe('0');
 seek(2.125);const old=second.targets.at(-1);seek(2.5);present(second,old);
 expect(second.node.style.opacity).toBe('0');present(first);
 expect(mocks.element.dataset.previewTime).toBe('1.125');
 present(second);await vi.advanceTimersByTimeAsync(0);
 expect(second.node.style.opacity).toBe('1');expect(first.dispose).toHaveBeenCalledOnce();expect(first.node.isConnected).toBe(false);
 first.callbacks.failed(new Error('late'));present(first);
 expect(mocks.element.dataset.previewTime).toBe('2.5');expect(mocks.element.dataset.previewError).toBeUndefined();
});
it('catches a display change on the next exact target even without a resize event',async()=>{
 await mount();display(2560,1440);seek(2.125);
 expect(mocks.instances).toHaveLength(2);expect(mocks.instances[1].targets.at(-1).time).toBe(2.125);
 present(mocks.instances[1]);expect(mocks.element.dataset.previewTime).toBe('2.125');
});
it('rearms the DPR listener and removes display listeners when the page closes',async()=>{
 await mount();const previous=mocks.queries.at(-1),changed=previous.addEventListener.mock.calls[0][1];
 display(1512,982,1);changed();
 expect(mocks.instances).toHaveLength(2);expect(previous.removeEventListener).toHaveBeenCalledWith('change',changed);
 const current=mocks.queries.at(-1);expect(current.media).toContain('1dppx');
 window.dispatchEvent(new Event('pagehide'));expect(current.removeEventListener).toHaveBeenCalledWith('change',changed);
 display(2560,1440);window.dispatchEvent(new Event('resize'));expect(mocks.instances).toHaveLength(2);
});
it('preserves playback and retires an unfinished replacement on another screen change',async()=>{
 await mount();seek(1.125);const first=mocks.instances[0];present(first);mocks.actions.playback({type:'play'});
 display(2560,1440);window.dispatchEvent(new Event('resize'));const second=mocks.instances[1];
 display(1920,1080);window.dispatchEvent(new Event('resize'));const third=mocks.instances[2];
 expect(mocks.clock.read().view).toMatchObject({time:1.125,playing:true});
 expect(second.dispose).toHaveBeenCalledOnce();expect(first.dispose).toHaveBeenCalledOnce();
 present(second);expect(third.node.style.opacity).toBe('0');
 expect(first.node.isConnected).toBe(false);expect(first.dispose).toHaveBeenCalledOnce();
 present(third);
 expect(first.dispose).toHaveBeenCalledOnce();expect(third.targets.at(-1).time).toBe(1.125);
 expect(mocks.clock.read().view.playing).toBe(true);
});
it('replaces a display during background export and releases the old picture before initialization',async()=>{
 await mount();seek(1.125);const first=mocks.instances[0];present(first);
 mocks.state={...mocks.state,export:{locked:true}};await vi.advanceTimersByTimeAsync(400);
 display(2560,1440);window.dispatchEvent(new Event('resize'));
 seek(2.125);
 expect(mocks.instances).toHaveLength(2);const second=mocks.instances[1];expect(second.targets.at(-1).time).toBe(2.125);
 second.callbacks.failed(new Error('initialization failed'));
 expect(first.dispose).toHaveBeenCalledOnce();expect(first.node.isConnected).toBe(false);expect(second.node.style.opacity).toBe('0');
});

it('rebuilds a failed preview once, releases its previous scene, then resumes the original play intent',async()=>{
 await mount();seek(1.125);const first=mocks.instances[0];present(first);
 mocks.actions.playback({type:'play'});first.callbacks.failed(new Error('Preview stopped responding'));
 expect(mocks.instances).toHaveLength(2);const replacement=mocks.instances[1];
 expect(first.dispose).toHaveBeenCalledOnce();expect(first.node.isConnected).toBe(false);
 expect(mocks.clock.read().view).toMatchObject({playing:false,starting:true});expect(mocks.element.dataset.playing).toBe('true');expect(mocks.element.dataset.previewCurrent).toBe('false');
 expect(replacement.targets.at(-1).time).toBe(1.125);
 first.callbacks.failed(new Error('late'));present(first);
 expect(mocks.instances).toHaveLength(2);expect(replacement.node.style.opacity).toBe('0');
 present(replacement);
 expect(first.dispose).toHaveBeenCalledOnce();expect(mocks.element.dataset.previewError).toBeUndefined();
 expect(mocks.clock.read().view).toMatchObject({time:1.125,playing:true});
});
it('bounds automatic recovery and lets Play replace the failed host without a page reload',async()=>{
 await mount();mocks.instances[0].callbacks.failed(new Error('Preview initialization timed out'));
 expect(mocks.instances).toHaveLength(2);const failed=mocks.instances[1];
 failed.callbacks.failed(new Error('Still unavailable'));present(failed);
 await vi.advanceTimersByTimeAsync(4000);
 expect(mocks.instances).toHaveLength(2);expect(mocks.element.dataset.previewError).toContain('Still unavailable');
 expect(mocks.element.dataset.previewCurrent).toBe('false');
 mocks.actions.playback({type:'play'});
 expect(mocks.instances).toHaveLength(3);present(mocks.instances[2]);
 expect(mocks.element.dataset.previewError).toBeUndefined();expect(mocks.element.dataset.previewCurrent).toBe('true');
});
it('does not replenish the retry budget on successful frames or playback clock targets',async()=>{
 await mount();const first=mocks.instances[0];present(first);mocks.actions.playback({type:'play'});
 first.callbacks.failed(new Error('Transient failure'));const replacement=mocks.instances[1];present(replacement);
 mocks.clock.dispatch({type:'seek',time:1});present(replacement);
 replacement.callbacks.failed(new Error('Repeated frame failure'));
 await vi.advanceTimersByTimeAsync(400);
 expect(mocks.instances).toHaveLength(2);expect(mocks.element.dataset.previewError).toContain('Repeated frame failure');
 expect(mocks.clock.read().view.playing).toBe(false);
});
it('defers preview recovery while the project is disconnected and rebuilds when its connection returns',async()=>{
 await mount();const first=mocks.instances[0];present(first);
 const fetcher=vi.mocked(fetch),online=fetcher.getMockImplementation()!;
 fetcher.mockRejectedValue(new TypeError('Failed to fetch'));await vi.advanceTimersByTimeAsync(400);
 first.callbacks.failed(new Error('Preview initialization timed out'));
 expect(mocks.instances).toHaveLength(1);expect(mocks.element.dataset.previewRecovering).toBeUndefined();
 expect(mocks.element.dataset.previewCurrent).toBe('false');
 fetcher.mockImplementation(online);await vi.advanceTimersByTimeAsync(2000);
 expect(mocks.instances).toHaveLength(2);present(mocks.instances[1]);
 expect(mocks.element.dataset.previewCurrent).toBe('true');
});
it.each(['pause','toggle','seek','source','close'])('does not resume cancelled playback after recovery (%s)',async action=>{
 await mount();seek(1);const first=mocks.instances[0];present(first);mocks.actions.playback({type:'play'});
 first.callbacks.failed(new Error('Preview stopped responding'));const replacement=mocks.instances[1];
 expect(replacement).toBeDefined();const old=replacement.targets.at(-1);
 if(action==='pause')mocks.actions.playback({type:'pause'});
 if(action==='toggle')mocks.actions.playback({type:'play'});
 if(action==='seek')seek(2);
 if(action==='source'){mocks.state={...mocks.state,generation:'2'};await vi.advanceTimersByTimeAsync(400);}
 if(action==='close')window.dispatchEvent(new Event('pagehide'));
 present(replacement,old);
 if(action==='close'){expect(replacement.dispose).toHaveBeenCalledOnce();return;}
 present(mocks.instances.at(-1));expect(mocks.clock.read().view.playing).toBe(false);
 if(action==='seek')expect(mocks.element.dataset.previewTime).toBe('2');
});
it('defers rebuilding a failed host during history work and recovers after it unlocks',async()=>{
 await mount();const first=mocks.instances[0];present(first);
 mocks.state={...mocks.state,historyOperation:{kind:'restore'}};await vi.advanceTimersByTimeAsync(400);
 first.callbacks.failed(new Error('Preview initialization timed out'));
 expect(mocks.instances).toHaveLength(1);
 mocks.state={...mocks.state,historyOperation:undefined};await vi.advanceTimersByTimeAsync(400);
 expect(mocks.instances).toHaveLength(2);present(mocks.instances[1]);
 expect(mocks.element.dataset.previewCurrent).toBe('true');expect(mocks.clock.read().view.playing).toBe(false);
});

it('submits one target per explicit seek and reuses the scene while dragging',async()=>{
 await mount();const first=mocks.instances[0];present(first);const count=mocks.targets.length;
 for(const time of [1,2,3])seek(time);
 expect(mocks.targets.length-count).toBe(3);expect(mocks.instances).toHaveLength(1);expect(first.dispose).not.toHaveBeenCalled();
 seek(3);expect(mocks.targets.length-count).toBe(4);
});
it('stops a scene while source builds, keeps it stopped on compilation failure and initializes only the final version',async()=>{
 await mount();const first=mocks.instances[0];present(first);
 mocks.state={...mocks.state,preparing:true,sourceCurrent:false};await vi.advanceTimersByTimeAsync(400);
 expect(first.dispose).toHaveBeenCalledOnce();expect(first.node.isConnected).toBe(false);
 seek(2);expect(mocks.instances).toHaveLength(1);
 mocks.state={...mocks.state,preparing:false,error:'compile failed'};await vi.advanceTimersByTimeAsync(400);
 expect(mocks.instances).toHaveLength(1);
 mocks.state={...mocks.state,generation:'2',preparing:false,error:undefined,sourceCurrent:true};await vi.advanceTimersByTimeAsync(400);
 expect(mocks.instances).toHaveLength(2);present(first);expect(mocks.element.dataset.previewCurrent).toBe('false');
 present(mocks.instances[1]);expect(mocks.element.dataset.previewCurrent).toBe('true');
});
it('preserves the scene for Checkpoint creation but releases it for restoration',async()=>{
 await mount();const first=mocks.instances[0];present(first);
 mocks.state={...mocks.state,historyOperation:{kind:'create'}};await vi.advanceTimersByTimeAsync(400);
 expect(first.dispose).not.toHaveBeenCalled();
 mocks.state={...mocks.state,historyOperation:{kind:'restore'}};await vi.advanceTimersByTimeAsync(400);
 expect(first.dispose).toHaveBeenCalledOnce();expect(first.node.isConnected).toBe(false);
});
it('requests the picture when transient source unavailability clears without another build or document change',async()=>{
 await mount();const first=mocks.instances[0];present(first);
 mocks.state={...mocks.state,generation:'2',sourceCurrent:false,preparing:false,document:{...mocks.state.document,revision:2}};
 await vi.advanceTimersByTimeAsync(400);
 expect(first.dispose).toHaveBeenCalledOnce();expect(mocks.instances).toHaveLength(1);
 mocks.state={...mocks.state,sourceCurrent:true};await vi.advanceTimersByTimeAsync(400);
 expect(mocks.instances).toHaveLength(2);expect(mocks.instances[1].targets.at(-1)).toMatchObject({revision:2,time:0});
 present(mocks.instances[1]);expect(mocks.element.dataset.previewCurrent).toBe('true');
});

it('restricts experimental native video playback in Standard Studio to 1x real-time mode and persists sequential preference',async()=>{
 history.replaceState(null,'','/?mh-native-video=1');
 await mount();const first=mocks.instances[0];present(first);
 mocks.actions.playback({type:'play'});
 mocks.clock.started(false);
 expect(first.targets.at(-1)).toMatchObject({nativeVideoPlaying:true});

 // Switching to 2x disables native video playback immediately and writes frame-playback=false.
 mocks.actions.playbackMode(2);
 expect(first.invalidate).toHaveBeenCalled();
 expect(first.targets.at(-1)).toMatchObject({nativeVideoPlaying:false});
 expect(localStorage.getItem('mh.studio.frame-playback')).toBe('false');

 // Switching to sequential keeps native video off and writes frame-playback=true.
 mocks.actions.playbackMode('sequential');
 expect(localStorage.getItem('mh.studio.frame-playback')).toBe('true');
 expect(first.targets.at(-1)).toMatchObject({nativeVideoPlaying:false});

 // Returning to 1x re-enables native video playback and clears frame-playback.
 mocks.actions.playbackMode(1);
 expect(localStorage.getItem('mh.studio.frame-playback')).toBe('false');
 expect(first.targets.at(-1)).toMatchObject({nativeVideoPlaying:true});
});
