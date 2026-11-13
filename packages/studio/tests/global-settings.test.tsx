// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GlobalSettingsPanel } from '../src/components/history/GlobalSettingsPanel.js';
afterEach(cleanup);
it('keeps only project settings while playback always loops without a switch',()=>{
 const props={settings:{width:800,height:450,duration:3,fps:30},contextKey:'a:1',locked:false,
   commit:vi.fn(async()=>{}),rename:vi.fn(async()=>{}),title:'Demo'};
 render(<GlobalSettingsPanel {...props}/>);
 expect(screen.queryByRole('checkbox',{name:'循环播放'})).toBeNull();
 expect((screen.getByRole('textbox',{name:'工程名称'}) as HTMLInputElement).value).toBe('Demo');
 expect(screen.getByRole('textbox',{name:'宽度（px）'})).toBeTruthy();
 expect(screen.queryByLabelText('Global parameters')).toBeNull();expect(props.commit).not.toHaveBeenCalled();
});
