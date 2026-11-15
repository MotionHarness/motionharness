import {UiProvider} from '@motionharness/ui/provider';
// @vitest-environment jsdom
import {expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {render,fireEvent,cleanup} from '@testing-library/react';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionKeyframe,editCompositionTimeRemap} from '@motionharness/core/composition';
import {KeyframeSelectionPanel} from '../src/components/timeline/KeyframeSelectionPanel.js';
vi.mock('../src/components/parameters/ParameterField.js',()=>({ParameterField:({onCommit}:{onCommit(value:number):void})=>createElement('button',{onClick:()=>onCommit(-6)},'Change value')}));
it('edits a remapped key value directly from its project occurrence without moving it',async()=>{
 const Sound=defineComponent({id:'sound',parameters:{gain:field.number({label:'Gain',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:0}]}})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'local',component:Sound,width:100,height:100,duration:3,fps:30}));let doc=createCompositionDocument(schema);const id=doc.rootInstanceId;
 doc=editCompositionTimeRemap(doc,schema,{instanceId:id,expectedRevision:0,remap:{keyframes:[{time:0,value:0},{time:3,value:6}]}});const key=doc.instances[id].tracks.gain.keyframes[1];
 let next=doc;const ui=render(<UiProvider><KeyframeSelectionPanel document={doc} schema={schema} selection={[{instanceId:id,parameter:'gain',keyframeId:key.id,occurrenceTime:.5}]} locked={false} commit={async()=>{}} commitValue={async(reference,value)=>{next=editCompositionKeyframe(doc,schema,{...reference,value:value as number,expectedRevision:doc.revision});}}/></UiProvider>);
 fireEvent.click(ui.getByRole('button',{name:'Change value'}));expect(next.instances[id].tracks.gain.keyframes[1]).toMatchObject({time:1,value:-6});cleanup();
});
