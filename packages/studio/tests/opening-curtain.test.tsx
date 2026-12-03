// @vitest-environment jsdom
import {act,cleanup,fireEvent,render} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {OpeningCurtain} from '../src/components/moments/OpeningCurtain.js';
import {MonitorStatus} from '../src/components/canvas/MonitorStatus.js';
import {monitorState} from '../src/studio/monitor-state.js';
import {StudioThemeProvider} from '../src/lib/theme.js';

let lastOpeningBallProps:{
 phase:string;opening?:boolean;firstFrame?:boolean;centered?:boolean;onSettled?:()=>void;
}|undefined;

vi.mock('../src/components/moments/OpeningBall.js',()=>({
 OpeningBall(props:{phase:string;opening?:boolean;firstFrame?:boolean;centered?:boolean;onSettled?:()=>void}){
  lastOpeningBallProps=props;
  return <canvas className="studio-opening-ball" data-centered={props.centered?'true':'false'}/>;
 },
}));

afterEach(()=>{
 lastOpeningBallProps=undefined;
 cleanup();
 vi.useRealTimers();
});

it('keeps one centred ball until the first frame arrives, then reveals and finishes once settled',()=>{
 vi.useFakeTimers();
 const onDone=vi.fn();
 const view=render(
  <StudioThemeProvider>
   <OpeningCurtain phase="loading" opening firstFrame={false} onDone={onDone}/>
  </StudioThemeProvider>,
 );
 const curtain=view.container.querySelector('.studio-opening-curtain')!;
 expect(curtain.getAttribute('data-state')).toBe('loading');
 expect(lastOpeningBallProps?.centered).toBe(true);
 expect(onDone).not.toHaveBeenCalled();

 // Normal without a presented first frame still waits behind the curtain.
 view.rerender(
  <StudioThemeProvider>
   <OpeningCurtain phase="normal" opening firstFrame={false} onDone={onDone}/>
  </StudioThemeProvider>,
 );
 expect(curtain.getAttribute('data-state')).toBe('loading');

 // First frame arrives: curtain starts revealing while the same ball folds into To Agent.
 view.rerender(
  <StudioThemeProvider>
   <OpeningCurtain phase="normal" opening firstFrame onDone={onDone}/>
  </StudioThemeProvider>,
 );
 expect(curtain.getAttribute('data-state')).toBe('revealing');
 expect(lastOpeningBallProps).toMatchObject({phase:'normal',opening:true,firstFrame:true,centered:true});
 expect(onDone).not.toHaveBeenCalled();

 act(()=>{lastOpeningBallProps?.onSettled?.();});
 expect(onDone).not.toHaveBeenCalled();

 act(()=>{vi.advanceTimersByTime(520);});
 expect(onDone).toHaveBeenCalledOnce();
});

it('reveals stage-1 errors without completing, resets on retry, and cuts fade short on skip',()=>{
 vi.useFakeTimers();
 const onDone=vi.fn();
 const view=render(
  <div data-mh-studio="">
   <StudioThemeProvider>
    <OpeningCurtain phase="loading" opening={false} firstFrame={false} canComplete={false} onDone={onDone}/>
   </StudioThemeProvider>
  </div>,
 );
 const curtain=view.container.querySelector('.studio-opening-curtain')!;

 view.rerender(
  <div data-mh-studio="">
   <StudioThemeProvider>
    <OpeningCurtain phase="error" opening={false} firstFrame={false} canComplete={false} onDone={onDone}/>
   </StudioThemeProvider>
  </div>,
 );
 expect(curtain.getAttribute('data-state')).toBe('revealing');
 expect(curtain.getAttribute('data-tone')).toBe('error');
 act(()=>{vi.advanceTimersByTime(1000);});
 expect(onDone).not.toHaveBeenCalled();

 // Retrying resumes loading cleanly on the same curtain instance.
 view.rerender(
  <div data-mh-studio="">
   <StudioThemeProvider>
    <OpeningCurtain phase="loading" opening={false} firstFrame={false} canComplete={false} onDone={onDone}/>
   </StudioThemeProvider>
  </div>,
 );
 expect(curtain.getAttribute('data-state')).toBe('loading');

 // Once active and first frame arrives, a keypress skips the fade immediately.
 view.rerender(
  <div data-mh-studio="">
   <StudioThemeProvider>
    <OpeningCurtain phase="normal" opening firstFrame canComplete onDone={onDone}/>
   </StudioThemeProvider>
  </div>,
 );
 expect(curtain.getAttribute('data-state')).toBe('revealing');
 fireEvent.keyDown(view.container.firstElementChild!,{key:'Escape'});
 expect(curtain.hasAttribute('data-skipped')).toBe(true);
 act(()=>{lastOpeningBallProps?.onSettled?.();});
 expect(onDone).toHaveBeenCalledOnce();
});

it('suppresses the monitor OpeningBall while the opening curtain owns the transition',()=>{
 const state=monitorState({hasFrame:false});
 const view=render(<MonitorStatus state={state} hideBall/>);
 expect(view.container.querySelector('.studio-opening-ball')).toBeNull();
 view.rerender(<MonitorStatus state={state}/>);
 expect(view.container.querySelector('.studio-opening-ball')).toBeTruthy();
});
