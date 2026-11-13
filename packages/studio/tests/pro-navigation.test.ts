// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {revealProDestination} from '../src/studio/pro-navigation.js';
afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();});
it('enters a newly created text field and selects its contents',()=>{
 document.body.innerHTML='<aside><fieldset data-instance-id="text"><details><summary>Fields</summary><section data-testid="field-text-text"><textarea>New text</textarea></section></details></fieldset></aside>';
 HTMLElement.prototype.scrollIntoView=vi.fn();
 revealProDestination(document.querySelector('aside')!,{instanceId:'text',parameter:'text',focusText:true});
 const input=document.querySelector('textarea')!;
 expect(document.activeElement).toBe(input);expect(input.selectionStart).toBe(0);expect(input.selectionEnd).toBe(input.value.length);
 expect(document.querySelector('details')!.open).toBe(true);
});
it('reveals the property without relying on a mounted timeline row or changing input values',()=>{
 document.body.innerHTML='<main class="studio-workspace-shell"><div data-timeline-instance="child"></div><aside><fieldset data-instance-id="child"><details><summary>Fields</summary><section data-testid="field-child-title"><input value="unchanged"></section></details></fieldset></aside></main>';
 const calls:Element[]=[];HTMLElement.prototype.scrollIntoView=function(){calls.push(this);};
 const inspector=document.querySelector('aside')!;
 revealProDestination(inspector,{instanceId:'child',parameter:'title'});
 expect(document.querySelector('details')!.open).toBe(true);
 expect(document.activeElement?.getAttribute('data-testid')).toBe('field-child-title');
 expect((document.querySelector('input') as HTMLInputElement).value).toBe('unchanged');
 expect(calls.map(el=>el.tagName)).toEqual(['SECTION']);
});
it('focuses the owner when a conditional parameter has no visible field',()=>{
 document.body.innerHTML='<aside><fieldset data-instance-id="child"></fieldset></aside>';
 HTMLElement.prototype.scrollIntoView=()=>{};
 revealProDestination(document.querySelector('aside')!,{instanceId:'child',parameter:'hidden'});
 expect(document.activeElement?.getAttribute('data-instance-id')).toBe('child');
});
it('reveals a marker target while keeping the comment input focused',()=>{
 document.body.innerHTML='<textarea aria-label="Comment"></textarea><aside><fieldset data-instance-id="child"><details><summary>Fields</summary><section data-testid="field-child-title"></section></details></fieldset></aside>';
 HTMLElement.prototype.scrollIntoView=vi.fn();
 const comment=document.querySelector('textarea')!;comment.focus();
 revealProDestination(document.querySelector('aside')!,{instanceId:'child',parameter:'title'},false);
 expect(document.querySelector('details')!.open).toBe(true);
 expect(document.activeElement).toBe(comment);
 expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
});
it('opens the matching effect field or time controls instead of the owner heading',()=>{
 document.body.innerHTML='<aside><fieldset data-instance-id="child"><details><summary>Effects</summary><details><summary>Blur</summary><section data-testid="effect-blur-radius"></section></details></details><details class="studio-time-controls"><summary>Time</summary></details></fieldset></aside>';
 HTMLElement.prototype.scrollIntoView=vi.fn();
 const inspector=document.querySelector('aside')!;
 revealProDestination(inspector,{instanceId:'child',parameter:'effects',effectId:'blur',name:'radius'},false);
 const field=document.querySelector<HTMLElement>('[data-testid="effect-blur-radius"]')!;
 expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(field);
 expect(field.closest('details')!.open).toBe(true);
 expect(field.closest('details')!.parentElement!.closest('details')!.open).toBe(true);
 revealProDestination(inspector,{instanceId:'child',channel:'time-remap'},false);
 const time=document.querySelector<HTMLDetailsElement>('.studio-time-controls')!;
 expect(time.open).toBe(true);
 expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(time);
});
