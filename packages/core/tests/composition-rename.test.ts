import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument,renameComposition,validateCompositionDocument} from '../src/composition/document.js';

import {applyCompositionBatch} from '../src/composition/batch.js';
const schema=discoverComposition(defineComposition({id:'identity',width:100,height:100,fps:30,duration:3,component:defineComponent({id:'root',parameters:{},component:()=>null})}));

it('rejects invalid titles and stale changes, including atomic batch failure',()=>{
 const before=createCompositionDocument(schema);
 for(const title of ['', ' ', ' leading', 'trailing ', 'bad\nname', 'x'.repeat(201)])expect(()=>renameComposition(before,schema,{title,expectedRevision:0})).toThrow();
 expect(()=>renameComposition(before,schema,{title:'New',expectedRevision:1})).toThrow(/changed/);
 expect(()=>applyCompositionBatch(before,schema,{expectedRevision:0,operations:[{type:'settings',settings:{fps:60}},{type:'rename',title:''}]})).toThrow();
 expect(before.settings.fps).toBe(30);expect(before.title).toBeUndefined();
});
