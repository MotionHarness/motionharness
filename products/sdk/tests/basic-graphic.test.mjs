import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Graphic,basicGraphicPresets,defineComponent,defineComposition,discoverComposition,field} from '../dist/index.js';
test('basic graphics render as ordinary React with explicit editable geometry',()=>{
 const defaults=Object.fromEntries(Object.entries(Graphic.definition.parameters).map(([key,field])=>[key,field.default]));
 const text=renderToStaticMarkup(createElement(Graphic,{...defaults,kind:'text',text:'<safe>\nTitle',fontSize:36}));
 assert.match(text,/&lt;safe&gt;/);assert.match(text,/font-size:36px/);assert.match(text,/white-space:pre-wrap/);assert.match(text,/width:240px/);
 const ellipse=renderToStaticMarkup(createElement(Graphic,{...defaults,kind:'ellipse'}));assert.match(ellipse,/border-radius:50%/);assert.doesNotMatch(ellipse,/>文字</);
 const rectangle=renderToStaticMarkup(createElement(Graphic,{...defaults,kind:'rectangle',radius:12}));assert.match(rectangle,/border-radius:12px/);
});
test('the same standard presets are discoverable in an authored list',()=>{
 const Root=defineComponent({id:'root',parameters:{graphics:field.componentList({label:'Graphics',component:Graphic,presets:basicGraphicPresets})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'basic',component:Root,width:800,height:450,fps:30,duration:3}));
 assert.deepEqual(Object.keys(schema.components.root.parameters.graphics.presets),['text','rectangle','ellipse']);
 assert.equal(schema.components['mh.graphic'].parameters.x.kind,'number');
 assert.equal(schema.components['mh.graphic'].parameters.opacity.animatable,true);
});
test('text layout and shape borders remain editable ordinary CSS',()=>{
 const defaults=Object.fromEntries(Object.entries(Graphic.definition.parameters).map(([key,field])=>[key,field.default]));
 const text=renderToStaticMarkup(createElement(Graphic,{...defaults,kind:'text',verticalAlign:'bottom',align:'right',lineHeight:1.6}));
 assert.match(text,/align-items:flex-end/);assert.match(text,/justify-content:flex-end/);assert.match(text,/line-height:1.6/);
 const shape=renderToStaticMarkup(createElement(Graphic,{...defaults,stroke:'#ff0000',strokeWidth:3}));assert.match(shape,/border:3px solid #ff0000/);
});
test('typewriter uses graphemes and MotionHarness time, while counters use declared animated values',async()=>{
 const {RuntimeProvider}=await import('../dist/authoring-runtime.js');
 const defaults=Object.fromEntries(Object.entries(Graphic.definition.parameters).map(([key,field])=>[key,field.default]));
 const render=(time,props)=>renderToStaticMarkup(createElement(RuntimeProvider,{value:{time,renderInstance:()=>null}},createElement(Graphic,{...defaults,kind:'text',...props})));
 const props={text:'👩‍👩‍👧‍👧AB',revealEnabled:true,reveal:1/3,cursor:true,cursorText:'_',blinkRate:1};
 const on=render(0,props),off=render(0.6,props);assert.match(on,/👩‍👩‍👧‍👧<span aria-hidden="true">_<\/span>/);assert.doesNotMatch(off,/aria-hidden/);assert.doesNotMatch(on,/AB/);assert.equal(render(0,props),on);
 const counter=render(0,{textSource:'counter',counter:1234.5,decimals:2,prefix:'$',suffix:' USD'});assert.match(counter,/\$1,234.50 USD/);
 assert.equal(Object.hasOwn(Graphic.definition,'validate'),false);assert.equal(Graphic.definition.parameters.counter.animatable,true);assert.equal(Graphic.definition.parameters.reveal.animatable,true);
});
test('font-backed text resolves the prepared font without losing editable geometry ownership',async()=>{
 const {defineTextComponent}=await import('../dist/index.js');const {RuntimeProvider}=await import('../dist/authoring-runtime.js');
 const font={$asset:'f'.repeat(64),kind:'font',name:'brand.woff2'},Text=defineTextComponent({id:'brand-title',font});
 assert.doesNotThrow(()=>discoverComposition(defineComposition({id:'font-text',component:Text,width:800,height:450,fps:30,duration:3})));
 const values=Object.fromEntries(Object.entries(Text.definition.parameters).map(([key,field])=>[key,field.default]));
 const resolved=[];const runtime={time:0,instanceId:'title-instance',definitionId:'brand-title',instanceEntry:true,numericAnimations:Object.fromEntries(Object.entries(values).filter(([,value])=>typeof value==='number').map(([name,value])=>[name,{value,animated:false}])),renderInstance:()=>null,resources:{url:()=>'',fontFamily:reference=>{resolved.push(reference);return 'prepared-brand-font';}}};
 const html=renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Text,{...values,text:'Brand'})));
 assert.deepEqual(resolved,[font]);assert.match(html,/font-family:prepared-brand-font/);assert.match(html,/data-mh-layer="title-instance"/);
 assert.throws(()=>defineTextComponent({id:'bad',font:{...font,kind:'image'}}),/font original/);
});
test('standard graphic effects wrap content inside its editable geometry and fill its box',async()=>{
 const {createEffect}=await import('../dist/index.js');
 const defaults=Object.fromEntries(Object.entries(Graphic.definition.parameters).map(([key,field])=>[key,field.default]));
 const html=renderToStaticMarkup(createElement(Graphic,{...defaults,effects:[createEffect({type:'blur',params:{radius:6}},'blur')]}));
 assert.match(html,/data-mh-basic=/);assert.match(html,/width:100%;height:100%/);assert.match(html,/filter:blur\(6px\)/);
 assert.ok(html.indexOf('data-mh-basic=')<html.indexOf('data-mh-effect="blur"'));
});
