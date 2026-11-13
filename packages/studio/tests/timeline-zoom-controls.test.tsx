// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within,waitFor} from '@testing-library/react';
import {TimelineZoomControls} from '../src/components/timeline/TimelineZoomControls.js';
import {createTimelineState,applyTimelineOperation,type TimelineOperation} from '../src/studio/timeline.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
beforeEach(()=>vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('shares scale and playhead anchoring between the inline group and compact popover',async()=>{
 const changes=vi.fn();
 function Harness(){const [timeline,setTimeline]=useState(()=>createTimelineState({width:400,duration:4,fps:30}));const operation=(op:TimelineOperation)=>{changes(op);setTimeline(current=>applyTimelineOperation(current,op));};return <TimelineZoomControls timeline={timeline} time={2} locked={false} operation={operation}/>;}
 const view=render(<Harness/>,{wrapper:StudioThemeProvider});
 const inline=within(view.container.querySelector('.studio-zoom-inline') as HTMLElement);
 fireEvent.click(inline.getByRole('button',{name:'放大时间轴'}));
 expect(changes).toHaveBeenLastCalledWith({type:'zoom',pixelsPerSecond:125,anchorPixel:200});
 expect(Number(inline.getByRole('slider').getAttribute('aria-valuenow'))).toBeCloseTo(Math.log2(1.25));
 fireEvent.click(screen.getByRole('button',{name:'时间线缩放'}));
 const popup=within(await screen.findByRole('dialog',{name:'时间线缩放'}));
 expect(Number(popup.getByRole('slider').getAttribute('aria-valuenow'))).toBeCloseTo(Math.log2(1.25));
 fireEvent.click(popup.getByRole('button',{name:'放大时间轴'}));
 expect(changes).toHaveBeenLastCalledWith({type:'zoom',pixelsPerSecond:156.25,anchorPixel:200});
 expect(Number(inline.getByRole('slider').getAttribute('aria-valuenow'))).toBeCloseTo(Math.log2(1.5625));
 fireEvent.click(popup.getByRole('button',{name:'适配时间轴'}));
 expect(changes).toHaveBeenLastCalledWith({type:'fit'});
 expect(inline.getByRole('slider').getAttribute('aria-valuenow')).toBe('0');
 expect(view.container.textContent).not.toContain('%');
 fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});
 await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
});
it('locks the whole group and its compact entry during blocked edits',()=>{
 const operation=vi.fn(),view=render(<TimelineZoomControls timeline={createTimelineState({width:400,duration:4,fps:30})} time={0} locked operation={operation}/>,{wrapper:StudioThemeProvider});
 for(const button of view.container.querySelectorAll('button')){expect(button.disabled).toBe(true);fireEvent.click(button);}
 expect(operation).not.toHaveBeenCalled();
});
