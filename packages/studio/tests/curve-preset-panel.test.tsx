// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {evaluateEasing} from '@motionharness/sdk/easing';
import {CurvePresetPanel,curvePresetPath} from '../src/components/timeline/CurvePresetPanel.js';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('draws real easing samples and explicit jump endpoints',()=>{
 expect(curvePresetPath('ease-in')).toContain(`L32 ${32-evaluateEasing('ease-in',.5)*28}`);
 expect(curvePresetPath('ease-in')).not.toBe(curvePresetPath('linear'));
 expect(curvePresetPath('step-start')).toMatch(/^M4 32 L4 4/);expect(curvePresetPath('step-end')).toMatch(/L60 32 L60 4$/);
});
it('keeps reduced-motion previews static and does not dismiss the panel after selection',()=>{
 vi.stubGlobal('matchMedia',()=>({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()}));const raf=vi.fn();vi.stubGlobal('requestAnimationFrame',raf);
 const close=vi.fn(),apply=vi.fn();render(<UiProvider><CurvePresetPanel label="X" scope="segment" onScopeChange={()=>{}} canApply locked={false} close={close} apply={apply}/></UiProvider>);
 const preset=screen.getByRole('button',{name:'缓入'});fireEvent.focus(preset);fireEvent.click(preset);
 expect(raf).not.toHaveBeenCalled();expect(preset.querySelector('circle')?.getAttribute('cx')).toBe('32');expect(apply).toHaveBeenCalledWith('ease-in');expect(close).not.toHaveBeenCalled();expect(screen.queryByRole('menu')).toBeNull();
 fireEvent.keyDown(preset,{key:'Escape'});expect(close).toHaveBeenCalledOnce();
});
