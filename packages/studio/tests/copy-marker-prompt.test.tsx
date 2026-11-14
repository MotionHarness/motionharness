// @vitest-environment jsdom
import {cleanup,fireEvent,render,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {UiProvider} from '@motionharness/ui/provider';
import {StudioI18nProvider} from '../src/lib/i18n.js';
import {CopyMarkerPrompt} from '../src/components/timeline/CopyMarkerPrompt.js';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it.each([
 {locale:'zh-CN' as const,label:'复制读取提示词',prompt:'请读取工程中的 AI 标记，按评论逐项修改。',copied:'已复制'},
 {locale:'en' as const,label:'Copy marker prompt',prompt:'Read the AI markers in this project and address each comment.',copied:'Copied'},
])('copies the marker instruction in $locale without Hook configuration',async({locale,label,prompt,copied})=>{
 const writeText=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText}});
 const ui=render(<UiProvider><StudioI18nProvider locale={locale}><CopyMarkerPrompt/></StudioI18nProvider></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:label}));
 await waitFor(()=>expect(writeText).toHaveBeenCalledWith(prompt));
 expect(await ui.findByRole('button',{name:copied})).toBeTruthy();
 expect(ui.getByRole('status').textContent).toBe(copied);
});

it('offers manual copying when clipboard access fails',async()=>{
 vi.stubGlobal('navigator',{clipboard:{writeText:vi.fn(async()=>{throw new Error('Denied');})}});
 const ui=render(<UiProvider><CopyMarkerPrompt/></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'复制读取提示词'}));
 await waitFor(()=>expect(ui.getByRole('status').textContent).toBe('复制失败，请选择上方文字复制'));
 expect(ui.getByText('请读取工程中的 AI 标记，按评论逐项修改。')).toBeTruthy();
});
