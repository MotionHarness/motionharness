// @vitest-environment jsdom
import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {ProjectExportStatus} from '../src/components/workspace/ProjectExportStatus.js';
import {StudioI18nProvider} from '../src/lib/i18n.js';
afterEach(cleanup);
it('shows a striped indeterminate bar only while the project is being packed',()=>{
 const view=render(<StudioI18nProvider locale="zh-CN"><ProjectExportStatus active={false}/></StudioI18nProvider>);
 expect(screen.queryByRole('status')).toBeNull();
 view.rerender(<StudioI18nProvider locale="zh-CN"><ProjectExportStatus active/></StudioI18nProvider>);
 expect(screen.getByRole('status').textContent).toContain('正在导出工程…');
 const bar=screen.getByRole('progressbar');
 expect(bar.getAttribute('data-slot')).toBe('progress-rail');expect(bar.getAttribute('data-variant')).toBe('striped');
 expect(bar.hasAttribute('aria-valuenow')).toBe(false);
});
