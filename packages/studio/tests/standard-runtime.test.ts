// @vitest-environment jsdom
import {createElement} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import {createBrowserProjectSession,type BrowserProjectSession} from '../src/studio/browser-project-session.js';
import {createIsolatedStandardRuntime,mountStandardWorkStudio,type StandardWorkRuntime} from '../src/standard/index.js';
import type {StandardState} from '@motionharness/core/standard-viewport';

const mocks=vi.hoisted(()=>({sandboxed:vi.fn()}));
vi.mock('@motionharness/core/standard-preview',()=>({
  createStandardPreview:()=>{throw new Error('The local preview must not be used');},
  createSandboxedStandardPreview:(container:HTMLElement,page:string,state:any,callbacks:any,options:any)=>{
    const element=document.createElement('iframe');container.append(element);
    const preview={element,targets:[] as any[],setTarget(target:any){preview.targets.push(target);},invalidate(){},dispose:async()=>{element.remove();},callbacks,page,options,state};
    mocks.sandboxed(preview);return preview;
  },
}));
const config={version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:4,fps:30} as const;
const template={version:2,projectType:'standard',revision:0,settings:{width:320,height:180,duration:4,fps:30},audio:[]};
const base='https://preview.example/studio/token/';
const sessions:BrowserProjectSession[]=[];const mounted:{dispose():void}[]=[];
afterEach(()=>{mounted.splice(0).forEach(studio=>studio.dispose());sessions.splice(0).forEach(session=>session.dispose());mocks.sandboxed.mockReset();vi.unstubAllGlobals();vi.restoreAllMocks();vi.useRealTimers();document.head.replaceChildren();document.body.replaceChildren();});

it('opens the template page under the runtime base and takes audio only from the runtime report',async()=>{
  expect(()=>createIsolatedStandardRuntime({runtimeBase:'https://preview.example/studio/token'})).toThrow('directory');
  expect(()=>createIsolatedStandardRuntime({runtimeBase:'javascript:alert(1)//'})).toThrow();
  vi.useFakeTimers();
  const runtime=createIsolatedStandardRuntime({runtimeBase:base,audioTimeout:1000});
  expect(runtime).toMatchObject({mode:'isolated',capabilities:{exportPreview:false}});expect(runtime.ExportPreview).toBeUndefined();
  const pending=runtime.audioSources('1');
  const callbacks={presented:vi.fn(),failed:vi.fn()};
  runtime.createPreview(document.body,{generation:'1'} as any,callbacks,{drawingPixelRatio:2});
  const preview=mocks.sandboxed.mock.calls[0][0];
  expect([preview.page,preview.options]).toEqual([base+'studio/runtime.html',{drawingPixelRatio:2,runtimeBase:base}]);
  const tracks=[{src:base+'assets/a.mp3'}];
  preview.callbacks.declared(tracks);preview.callbacks.declared([]);
  await expect(pending).resolves.toBe(tracks);await expect(runtime.audioSources('1')).resolves.toBe(tracks);
  // A generation without a connected runtime reports a bounded failure.
  const missing=expect(runtime.audioSources('2')).rejects.toThrow('did not report its audio');
  await vi.advanceTimersByTimeAsync(1000);await missing;
});

it('mounts Standard Studio on a browser session with only the isolated runtime touching template code',async()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>0);vi.stubGlobal('cancelAnimationFrame',()=>{});
  document.body.innerHTML='<div id="root"></div>';
  const session=await createBrowserProjectSession({id:'template',content:{} as any,initialState:{document:structuredClone(template) as any,schema:config as any,buildId:'b',generation:'1',styles:[],sourceAssets:[]}});
  sessions.push(session);
  const runtime:StandardWorkRuntime=createIsolatedStandardRuntime({runtimeBase:base});
  const studio=mountStandardWorkStudio({root:document.getElementById('root')!,project:session,runtime,clientId:'web',
    urls:{storageKey:'template',asset:reference=>`https://assets.invalid/${reference.$asset}`,exportArtifact:()=>{throw new Error('No exports');}},features:{export:false,checkpoints:false,assets:false,agent:false,projectFiles:false}});
  mounted.push(studio);
  const preview=mocks.sandboxed.mock.calls[0][0];
  expect(preview.targets.at(-1)).toEqual({time:0,epoch:0,revision:0});
  // Export and project-file entries are absent rather than failing later.
  expect(document.querySelector('[data-telemetry-id="toolbar.export"]')).toBeNull();
  expect(document.querySelector('[data-telemetry-id="project.export-editable"]')).toBeNull();
  preview.callbacks.declared([]);
  preview.callbacks.presented({id:1,time:0,epoch:0,revision:0,buildId:'b',generation:'1'});
  const main=document.querySelector('main')!;
  expect([main.dataset.previewCurrent,main.dataset.previewRevision,main.dataset.previewTime]).toEqual(['true','0','0']);
  // A document edit through the kernel asks the same runtime for the new revision; undo returns.
  await session.request('rename',{title:'Edited',expectedRevision:0,expectedBuildId:'b'});
  await vi.waitFor(()=>expect(preview.targets.at(-1)).toMatchObject({revision:1}));
  expect(main.dataset.previewCurrent).toBe('false');
  preview.callbacks.presented({id:2,...preview.targets.at(-1),buildId:'b',generation:'1'});
  expect([main.dataset.previewCurrent,main.dataset.previewRevision]).toEqual(['true','1']);
  await session.request('undo',{expectedRevision:1,expectedBuildId:'b'});
  await vi.waitFor(()=>expect(preview.targets.at(-1)).toMatchObject({revision:2}));
  expect(session.getSnapshot().state!.document).not.toHaveProperty('title');
  // The embedding host keeps its session after Studio is disposed.
  studio.dispose();mounted.splice(0);
  expect(preview.element.isConnected).toBe(false);
  expect(session.getSnapshot().connection).not.toBe('closed');
});

it('keeps the completed frame visible while a buffered sandbox prepares the next target', async () => {
  const runtime = createIsolatedStandardRuntime({runtimeBase: base});
  const state: StandardState = {projectType: 'standard', schema: config, document: {...template, audio: []}, buildId: 'b', generation: '1', styles: [], sourceCurrent: true};
  const presented = vi.fn();
  const preview = runtime.createPreview(document.body, state, {presented, failed: vi.fn()}, {doubleBuffered: true});
  const receipt = (time: number, epoch = 0) => ({id: 1, time, epoch, revision: 0, buildId: 'b', generation: '1'});
  try {
    preview.setTarget({time: 0, epoch: 0, revision: 0});
    const first = mocks.sandboxed.mock.calls[0][0];
    first.callbacks.presented(receipt(0));
    expect(first.element.style.opacity).toBe('1');
    preview.setTarget({time: 1, epoch: 0, revision: 0});
    expect(mocks.sandboxed).toHaveBeenCalledTimes(2);
    const second = mocks.sandboxed.mock.calls[1][0];
    expect(first.element.style.opacity).toBe('1');
    expect(second.element.style.opacity).toBe('0');
    // A seek supersedes the preparing target; its old receipt must not swap buffers.
    preview.invalidate(1);
    preview.setTarget({time: 2, epoch: 1, revision: 0});
    second.callbacks.presented(receipt(1));
    expect(presented).toHaveBeenCalledTimes(1);
    expect(first.element.style.opacity).toBe('1');
    second.callbacks.presented({...receipt(2, 1), id: 2});
    expect(first.element.style.opacity).toBe('0');
    expect(second.element.style.opacity).toBe('1');
    preview.setTarget({time: 3, epoch: 1, revision: 0});
    expect(mocks.sandboxed).toHaveBeenCalledTimes(2);
    expect(first.targets.at(-1)).toEqual({time: 3, epoch: 1, revision: 0});
    expect(second.element.style.opacity).toBe('1');
    // Playback can advance faster than rendering. Finish this frame, then
    // prepare the latest pending time in the other buffer without starving presentation.
    preview.setTarget({time: 3.5, epoch: 1, revision: 0});
    preview.setTarget({time: 4, epoch: 1, revision: 0});
    expect(first.targets).toHaveLength(2);
    first.callbacks.presented({...receipt(3, 1), id: 2});
    expect(first.element.style.opacity).toBe('1');
    expect(second.targets.at(-1)).toEqual({time: 4, epoch: 1, revision: 0});
    expect(presented).toHaveBeenLastCalledWith({...receipt(3, 1), id: 2});
  } finally { await preview.dispose(); }
  expect(document.querySelector('iframe')).toBeNull();
});

it('the host can omit Checkpoints, the Agent, marker screenshots and product actions in Standard',async()=>{
  vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});vi.stubGlobal('requestAnimationFrame',()=>0);vi.stubGlobal('cancelAnimationFrame',()=>{});
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  const open=async(full:boolean)=>{
    document.body.innerHTML='<div id="root"></div>';
    const session=await createBrowserProjectSession({id:'template',content:{} as any,initialState:{document:structuredClone(template) as any,schema:config as any,buildId:'b',generation:'1',styles:[],sourceAssets:[],
      history:{revision:0,cursor:null,entries:[{id:'cp-1',label:'Saved look',created:'2026-11-14T00:00:00.000Z'}]}}});
    sessions.push(session);
    const calls:string[]=[],request=session.request;
    (session as {request:unknown}).request=((path:string,...rest:unknown[])=>{calls.push(path.split("?")[0]);return (request as any)(path,...rest);}) as typeof session.request;
    const studio=mountStandardWorkStudio({root:document.getElementById('root')!,project:session,runtime:createIsolatedStandardRuntime({runtimeBase:base}),clientId:'web',
      features:full?undefined:{export:false,checkpoints:false,assets:false,agent:false,projectFiles:false},
      notice:full?undefined:'修改保存在本浏览器，仅用于预览',
      urls:{storageKey:'template',asset:reference=>`https://assets.invalid/${reference.$asset}`,exportArtifact:()=>{throw new Error('No exports');}},
      topbarActions:full?()=>createElement('button',null,'软件更新'):undefined});
    mounted.push(studio);
    // Session edits keep the history panel populated.
    await session.request('rename',{title:'Edited',expectedRevision:0,expectedBuildId:'b'});
    await vi.waitFor(()=>expect(document.querySelector('[data-telemetry-id="dock.history"]')).not.toBeNull());
    (document.querySelector('[data-telemetry-id="dock.history"]') as HTMLButtonElement).click();
    await vi.waitFor(()=>expect(document.querySelector('.studio-unified-history')?.textContent).toMatch(/Rename project|重命名/));
    return {studio,calls};
  };
  const has=(id:string)=>document.querySelector(`[data-telemetry-id="${id}"]`)!==null;
  const button=(name:string)=>[...document.querySelectorAll('button')].some(item=>item.textContent===name);

  const local=await open(true);
  await vi.waitFor(()=>{
    for(const id of ['toolbar.export','dock.notes','checkpoint.label','components.history.project-history-panel.button.002']) expect(has(id),id).toBe(true);
    expect(document.querySelector('.studio-agent-row')).not.toBeNull();
  });
  expect(button('软件更新')).toBe(true);
  expect(document.querySelector('.studio-product-notice')).toBeNull();
  local.studio.dispose();mounted.splice(0);

  const {calls}=await open(false);
  expect(document.querySelector('[role="banner"] [role="note"]')?.textContent).toMatch(/^(修改保存在本浏览器，仅用于预览|Changes stay in this browser for preview only)$/);
  // Checkpoint creation and restore, the Agent row, notes and markers, export and host extensions are absent.
  for(const id of ['toolbar.export','dock.notes','checkpoint.label','components.history.project-history-panel.button.002','components.history.project-history-panel.button.001','markers.compose','markers.point']) expect(has(id),id).toBe(false);
  expect(document.querySelector('.studio-agent-row')).toBeNull();
  expect(button('软件更新')).toBe(false);
  // Undo, and seeking the session's edit history, stay.
  expect(has('toolbar.undo')).toBe(true);
  // The marker shortcut cannot start an AI marker.
  document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'m',bubbles:true}));
  expect(document.querySelector('.studio-pointing-guide')).toBeNull();
  // Nothing asked the host for an unsupported feature.
  expect(calls.filter(path=>/^(checkpoints|agent-sync|preview\/capture|assets)\b/.test(path))).toEqual([]);
});
