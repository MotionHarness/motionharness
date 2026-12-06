// @vitest-environment jsdom
import {act,cleanup,render as renderUi,screen} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {setLocale} from '@motionharness/core/i18n';
import {StudioI18nProvider} from '../src/lib/i18n.js';
import {WorkspaceErrorNotice,errorSummary} from '../src/components/workspace/WorkspaceErrorNotice.js';
import {StudioThemeProvider} from '../src/lib/theme.js';
const render=(ui:Parameters<typeof renderUi>[0])=>renderUi(ui,{wrapper:StudioThemeProvider});
afterEach(()=>{cleanup();setLocale('zh-CN');});
it('keeps full diagnostics in a collapsed disclosure while exposing the actionable first line',()=>{
 const message='Source failed: Title.tsx:23 expected expression\n    at build (source.js:12)\n    at activate (host.js:9)';
 const view=render(<WorkspaceErrorNotice message={message}/>);expect(screen.getByRole('alert').querySelector('strong')?.textContent).toBe(message.split('\n')[0]);
 const details=view.container.querySelector('details')!;expect(details.open).toBe(false);expect(details.querySelector('pre')?.textContent).toBe(message);
});
it('does not hide a short error or discard the tail of a long single-line diagnostic',()=>{
 const view=render(<WorkspaceErrorNotice message="Unknown third-party diagnostic"/>);expect(view.container.querySelector('details')?.open).toBe(false);expect(view.container.querySelector('pre')?.textContent).toBe('Unknown third-party diagnostic');
 const long='x'.repeat(500);view.rerender(<WorkspaceErrorNotice message={long}/>);expect(errorSummary(long)).toHaveLength(238);expect(view.container.querySelector('pre')?.textContent).toBe(long);
});

it('switches retained nested errors with the UI language and keeps the original diagnostic',()=>{
 const message='Preview failed; retaining the last valid frame: Frame preparation failed: Error: WebGL2 is unavailable';
 const view=render(<WorkspaceErrorNotice message={message}/>);
 expect(screen.getByRole('alert').querySelector('strong')?.textContent).toBe('预览失败，已保留最后一帧有效画面：帧准备失败：Error: 当前环境不支持 WebGL2');
 expect(view.container.querySelector('pre')?.textContent).toBe(message);
 act(()=>setLocale('en'));
 expect(screen.getByRole('alert').querySelector('strong')?.textContent).toBe(message);
 act(()=>setLocale('zh-CN'));
 expect(screen.getByRole('alert').querySelector('strong')?.textContent).toContain('当前环境不支持 WebGL2');
});

it('translates before shortening long asset errors and respects a host-specific locale',()=>{
 const name='我的素材-'.repeat(70)+'.mp4',message=`Original unavailable: ${name} (404)`;
 const view=render(<StudioI18nProvider locale="zh-CN"><WorkspaceErrorNotice message={message}/></StudioI18nProvider>);
 expect(screen.getByRole('alert').querySelector('strong')?.textContent).toMatch(/^素材原件不可用：我的素材-/);
 expect(view.container.querySelector('pre')?.textContent).toBe(message);
 view.rerender(<StudioI18nProvider locale="en"><WorkspaceErrorNotice message={message}/></StudioI18nProvider>);
 expect(screen.getByRole('alert').querySelector('strong')?.textContent).toMatch(/^Original unavailable:/);
});
