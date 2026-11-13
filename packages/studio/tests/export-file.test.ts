// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { chooseExportFile, exportFileName } from '../src/studio/export-file.js';

afterEach(() => { delete (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker; });
it('offers a QuickTime MOV file for ProRes without changing its extension to MP4', async () => {
  const select = vi.fn(async () => ({ name: 'overlay.mov' }));
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: select });
  expect(exportFileName('alpha/overlay', 'mov')).toBe('alpha_overlay.mov');
  const destination = await chooseExportFile('mov', 'alpha/overlay');
  expect(destination?.name).toBe('overlay.mov');
  expect(select).toHaveBeenCalledWith({ suggestedName: 'alpha_overlay.mov', types: [{ description: 'MOV', accept: { 'video/quicktime': ['.mov'] } }] });
});

it('suggests a usable image-sequence archive filename',()=>{
 expect(exportFileName('walk/cycle','png-sequence')).toBe('walk_cycle.zip');
 expect(exportFileName('walk','apng')).toBe('walk.apng');
});
