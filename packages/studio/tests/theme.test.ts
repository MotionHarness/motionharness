import {expect,it} from 'vitest';
import {defaultStudioTheme,studioThemeKey} from '../src/lib/theme.js';
it('defaults to the existing dark theme when no preference was saved',()=>{
 expect(defaultStudioTheme).toBe('dark');
 expect(studioThemeKey).toBe('mh.studio.theme');
});
