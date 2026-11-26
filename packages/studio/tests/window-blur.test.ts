// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {blurLeftPage} from '../src/studio/window-blur.js';

const blur=()=>{const event=new FocusEvent('blur');Object.defineProperty(event,'currentTarget',{value:window});return event;};
afterEach(()=>{document.body.replaceChildren();});

it('treats focus moving into a frame on the page as staying in Studio',()=>{
 const frame=document.createElement('iframe');frame.tabIndex=0;document.body.append(frame);frame.focus();
 expect(document.activeElement).toBe(frame);
 expect(blurLeftPage(blur())).toBe(false);
});

it('treats other window blurs as leaving the page',()=>{
 const button=document.createElement('button');document.body.append(button);button.focus();
 expect(blurLeftPage(blur())).toBe(true);
 button.blur();
 expect(blurLeftPage(blur())).toBe(true);
});
