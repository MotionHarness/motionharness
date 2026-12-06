// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,renderHook,screen} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {MARKER_COLORS} from '../src/components/markers/MarkerToken.js';
import {WorkspaceShell,defaultWorkspaceLayout} from '../src/components/workspace/WorkspaceShell.js';
import {readWorkspaceLayout,writeWorkspaceLayout} from '../src/studio/workspace-layout-storage.js';
import {readCreationColor} from '../src/studio/useMarkerInteraction.js';
import {readMonitorMuted,restoreMonitorVolume,writeMonitorMuted,writeMonitorVolume} from '../src/studio/monitor-storage.js';
import {useAudioMonitor} from '../src/studio/useAudioMonitor.js';
import {exportDismissalKey,sessionExportDismissal} from '../src/studio/export-dismissal.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {directRuntime} from './fixtures/work-runtime.js';

beforeEach(()=>{localStorage.clear();sessionStorage.clear();});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();localStorage.clear();sessionStorage.clear();});

it('remembers each variant\'s panel layout and dock tab, clamping what it reads back',()=>{
 writeWorkspaceLayout('pro',{...defaultWorkspaceLayout,dockWidth:410,timelineHeight:300,dockCollapsed:true,dockTab:'camera'});
 expect(readWorkspaceLayout('pro')).toMatchObject({dockWidth:410,timelineHeight:300,dockCollapsed:true,dockTab:'camera'});
 expect(readWorkspaceLayout('standard')).toEqual({});
 localStorage.setItem('mh.studio.layout.standard',JSON.stringify({dockWidth:99999,timelineHeight:'tall',dockCollapsed:'yes',dockTab:'bogus',standardTimelineHeight:5}));
 expect(readWorkspaceLayout('standard')).toEqual({dockWidth:560,standardTimelineHeight:96});
 localStorage.setItem('mh.studio.layout.standard','{not json');
 expect(readWorkspaceLayout('standard')).toEqual({});
});

it('restores the open dock tab and reports tab changes with the layout',()=>{
 vi.stubGlobal('ResizeObserver',class{constructor(private callback:(entries:unknown[])=>void){}observe(){this.callback([]);}unobserve(){}disconnect(){}});vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(1200);vi.spyOn(HTMLElement.prototype,'clientHeight','get').mockReturnValue(800);
 const change=vi.fn();
 render(<StudioThemeProvider><WorkspaceShell projectType="pro" title="Project" saveStatus="Saved" actions={null} canvas={()=>null} inspector={<p>Props</p>} settings={<p>Settings</p>}
  history={<p>Checkpoint history</p>} transport={null} timeline={null} locked={false} onThemeChange={()=>{}}
  initialLayout={{dockTab:'history'}} onLayoutChange={change}/></StudioThemeProvider>);
 expect(screen.getByText('Checkpoint history')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:/^属性/}));
 expect(screen.getByText('Props')).toBeTruthy();
 expect(change).toHaveBeenLastCalledWith(expect.objectContaining({dockTab:'properties'}));
});

it('remembers the marker creation colour only while it is in the palette',()=>{
 expect(readCreationColor()).toBe(MARKER_COLORS[0].value);
 localStorage.setItem('mh.studio.marker-color',MARKER_COLORS[2].value);
 expect(readCreationColor()).toBe(MARKER_COLORS[2].value);
 localStorage.setItem('mh.studio.marker-color','#123456');
 expect(readCreationColor()).toBe(MARKER_COLORS[0].value);
});

it('shares the remembered monitor mute and volume between Standard and Pro',()=>{
 expect(readMonitorMuted()).toBe(false);
 writeMonitorMuted(true);writeMonitorVolume(-9);
 expect(readMonitorMuted()).toBe(true);
 const player={setMonitorVolume:vi.fn()};restoreMonitorVolume(player);
 expect(player.setMonitorVolume).toHaveBeenCalledWith(-9);
 writeMonitorVolume(500);restoreMonitorVolume(player);expect(player.setMonitorVolume).toHaveBeenLastCalledWith(12);
 localStorage.setItem('mh.studio.monitor','{"muted":"yes","volumeDb":"loud"}');
 expect(readMonitorMuted()).toBe(false);
 const fresh={setMonitorVolume:vi.fn()};restoreMonitorVolume(fresh);expect(fresh.setMonitorVolume).not.toHaveBeenCalled();
});

it('starts the Pro monitor from the remembered mute and saves changes for Standard',()=>{
 const Sound=defineAudioComponent({id:'sound',asset:{$asset:'a'.repeat(64),kind:'audio',name:'sound.wav'}});
 const Root=defineComponent({id:'root',parameters:{sound:field.component({label:'Sound',component:Sound})},component:()=>null});
 const composition=defineComposition({id:'remembered-monitor',component:Root,width:100,height:100,duration:1,fps:30}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const resources={audio:vi.fn()} as unknown as CompositionResources;
 writeMonitorMuted(true);
 const {result}=renderHook(()=>useAudioMonitor(document,schema,resources,directRuntime(composition)));
 expect(result.current.monitorMuted).toBe(true);expect(result.current.audio).toBeUndefined();
 act(()=>result.current.changeMonitorMuted(false));
 expect(readMonitorMuted()).toBe(false);
});

it('keeps an export dismissal per project under one key for both variants',()=>{
 const first=sessionExportDismissal('project-a'),second=sessionExportDismissal('project-b');
 first.write('export-1');
 expect(sessionStorage.getItem(exportDismissalKey('project-a'))).toBe('export-1');
 expect(first.read()).toBe('export-1');expect(second.read()).toBeNull();
 first.write(null);expect(first.read()).toBeNull();
});
