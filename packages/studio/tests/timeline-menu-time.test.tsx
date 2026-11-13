// @vitest-environment jsdom
import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {StudioThemeProvider} from '../src/lib/theme.js';
import {PointerMenu} from '../src/components/common/PointerMenu.js';
import {TimelineMenuTime} from '../src/components/timeline/TimelineMenuTime.js';
afterEach(cleanup);
it('shows seconds and zero-based project frames for points and intervals',()=>{
 const ui=render(<StudioThemeProvider><PointerMenu point={{x:0,y:0}} close={()=>{}}><TimelineMenuTime time={1.4} fps={30}/></PointerMenu></StudioThemeProvider>);
 expect(screen.getByText('1.4 s · 42 帧')).toBeTruthy();
 ui.rerender(<StudioThemeProvider><PointerMenu point={{x:0,y:0}} close={()=>{}}><TimelineMenuTime time={0} end={1.4} fps={60}/></PointerMenu></StudioThemeProvider>);
 expect(screen.getByText('0 s · 0 帧 — 1.4 s · 84 帧')).toBeTruthy();
});
