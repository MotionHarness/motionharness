// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {markerEditorAnchor} from '../src/components/timeline/TimeMarkerEditor.js';

afterEach(()=>document.body.replaceChildren());
it('follows a visible toolbar button and retains its last position after overflow hides or removes it',()=>{
 const button=document.createElement('button');document.body.append(button);
 const saved=new DOMRect(100,500,32,32);
 let rect=saved;button.getBoundingClientRect=()=>rect;
 const anchor=markerEditorAnchor(saved,button).current;
 expect(anchor.getBoundingClientRect()).toBe(saved);
 const moved=new DOMRect(180,400,32,32);rect=moved;
 expect(anchor.getBoundingClientRect()).toBe(moved);
 rect=new DOMRect();
 expect(button.isConnected).toBe(true);
 expect(anchor.getBoundingClientRect()).toBe(moved);
 button.remove();
 expect(anchor.getBoundingClientRect()).toBe(moved);
});
it('uses the click position when the overflow button is already hidden before positioning starts',()=>{
 const button=document.createElement('button');document.body.append(button);
 button.getBoundingClientRect=()=>new DOMRect();
 const saved=new DOMRect(140,460,200,36);
 expect(markerEditorAnchor(saved,button).current.getBoundingClientRect()).toBe(saved);
});
