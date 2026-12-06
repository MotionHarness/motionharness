import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

// Sample the painted diamond: the button's text color doesn't determine its fill.
async function orangeFace(key) {
  const {data,width,height}=PNG.sync.read(await key.screenshot({scale:'css'})),colors=new Map();
  for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){
    const i=((Math.floor(height/2)+dy)*width+Math.floor(width/2)+dx)*4;
    const [r,g,b]=data.subarray(i,i+3);
    if(r-g>35&&g-b>25){const rgb=[r,g,b].join(',');colors.set(rgb,(colors.get(rgb)??0)+1);}
  }
  const [face,count]=[...colors].sort((a,b)=>b[1]-a[1])[0]??[];
  assert(count>14,'orange must fill the key, not only its outline or the playhead');
  return face;
}

test('Pro timeline keys stay orange and distinguish selection in both themes', {timeout:120000}, async t=>{
  const f=await nativeFixture(t,'keyframe-theme');
  const session=await f.project('keys',`import {defineComponent,defineComposition,field,Instance} from '@motionharness/sdk';
    const track=label=>field.number({label,default:0,animatable:true,defaultAnimation:{keyframes:[{time:.3,value:0,easing:'step-end'},{time:1,value:10}]}});
    const Dot=defineComponent({id:'dot',parameters:{x:track('X'),y:track('Y')},component:()=>null});
    const Scene=defineComponent({id:'scene',parameters:{dots:field.componentList({label:'Dots',component:Dot,initialItems:[{}]})},component:({dots})=>dots.map(d=><Instance key={d.$instance} value={d}/>)});
    export default defineComposition({id:'keys',component:Scene,width:160,height:90,duration:2,fps:30});`);
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});
  try {
    for(const theme of ['dark','light']){
      const res=await fetch(session.sessionUrl+'/api/studio/preferences',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme})});
      assert(res.ok);
      const page=await browser.newPage({viewport:{width:1400,height:900}});
      await page.goto(session.url);await page.locator(`[data-studio-shell][data-studio-theme="${theme}"]`).waitFor();
      const key=page.locator('.studio-timeline-key:not([data-keyframe-hold])').filter({has:page.locator('b')}).first();
      const rest=await orangeFace(key);
      assert.equal(await orangeFace(page.locator('.studio-timeline-key[data-keyframe-hold]').first()),rest,'hold squares share the key color');
      await key.click();await page.mouse.move(2,2);
      assert.equal(await key.getAttribute('aria-pressed'),'true');
      assert.notEqual(await orangeFace(key),rest,'selection must have a distinct orange face');
      await page.close();
    }
  } finally {await browser.close();}
});
