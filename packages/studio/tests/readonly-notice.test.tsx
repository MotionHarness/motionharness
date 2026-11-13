// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {setLocale} from '@motionharness/core/i18n';
import {ReadonlyNotice} from '../src/components/parameters/ReadonlyNotice.js';
afterEach(()=>{cleanup();setLocale('zh-CN');vi.unstubAllGlobals();});
it('copies the displayed localized platform prompt and preserves authored parameter names',async()=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});setLocale('en');
 render(<ReadonlyNotice reason="品牌标题由代码计算，不能直接修改。" prompt="让品牌标题可以手动调整。"/>);
 expect(screen.getByText('品牌标题 is computed by code and cannot be edited directly.')).toBeTruthy();
 expect(screen.getByText('Suggested prompt: Make 品牌标题 manually editable.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Copy suggestion'}));await waitFor(()=>expect(writeText).toHaveBeenCalledWith('Make 品牌标题 manually editable.'));
 act(()=>setLocale('zh-CN'));expect(screen.getByText('建议 prompt：让品牌标题可以手动调整。')).toBeTruthy();
});
