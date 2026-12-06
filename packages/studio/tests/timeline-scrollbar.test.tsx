// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TimelineScrollbar } from '../src/studio/TimelineScrollbar.js';
afterEach(()=>{cleanup();vi.useRealTimers();});
it('uses native scrolling and synchronizes wheel/zoom positions without feeding changes back',()=>{
 const onScrollOffset=vi.fn(),props={width:200,contentWidth:800,scroll:100,locked:false,onScrollOffset};
 const view=render(<TimelineScrollbar {...props}/>),bar=screen.getByRole('region',{name:'时间轴横向滚动'});
 expect(bar.scrollLeft).toBe(100);expect(bar.querySelector('input')).toBeNull();
 bar.scrollLeft=240;fireEvent.scroll(bar);expect(onScrollOffset).toHaveBeenCalledExactlyOnceWith(240,expect.any(Function));
 view.rerender(<TimelineScrollbar {...props} scroll={240}/>);fireEvent.scroll(bar);expect(onScrollOffset).toHaveBeenCalledTimes(1);
 view.rerender(<TimelineScrollbar {...props} scroll={240} locked/>);bar.scrollLeft=300;fireEvent.scroll(bar);expect(bar.scrollLeft).toBe(240);expect(onScrollOffset).toHaveBeenCalledTimes(1);
 view.rerender(<TimelineScrollbar {...props} contentWidth={200} scroll={0}/>);expect(screen.queryByRole('region',{name:'时间轴横向滚动'})).toBeNull();
});
it('shows the native thumb while scrolling and releases that state after inactivity',()=>{
 vi.useFakeTimers();const props={width:200,contentWidth:800,scroll:0,locked:false,onScrollOffset:()=>{}};
 const view=render(<TimelineScrollbar {...props}/>);view.rerender(<TimelineScrollbar {...props} scroll={40}/>);
 expect(screen.getByRole('region').getAttribute('data-scrolling')).toBe('true');
 act(()=>vi.advanceTimersByTime(700));expect(screen.getByRole('region').hasAttribute('data-scrolling')).toBe(false);
});
it('keeps newer native positions while a previous frame commits, then follows external navigation',()=>{
 const onScrollOffset=vi.fn(),props={width:200,contentWidth:800,scroll:100,locked:false,onScrollOffset};
 const view=render(<TimelineScrollbar {...props}/>),bar=screen.getByRole('region',{name:'时间轴横向滚动'});
 bar.scrollLeft=200;fireEvent.scroll(bar);
 // Another compositor step arrives before the previous React update paints.
 bar.scrollLeft=240;view.rerender(<TimelineScrollbar {...props} scroll={200} nativeCommit/>);expect(bar.scrollLeft).toBe(240);
 fireEvent.scroll(bar);view.rerender(<TimelineScrollbar {...props} scroll={240} nativeCommit/>);expect(bar.scrollLeft).toBe(240);
 view.rerender(<TimelineScrollbar {...props} scroll={350}/>);expect(bar.scrollLeft).toBe(350);
 expect(onScrollOffset).toHaveBeenCalledTimes(2);
});
