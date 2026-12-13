import { describe, expect, it } from "vitest";
import { defineComponent, defineComposition, discoverComposition, field, type InstanceReference } from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import { applyCompositionBatch } from "@motionharness/core/composition-commands";
import { deleteSelectedInstances } from "../src/studio/delete-selection.js";
import { duplicateSelectedInstances } from "../src/studio/duplicate-selection.js";
import { inspectorInstanceIds } from "../src/studio/inspector-scope.js";
import { effectDropTarget } from "../src/studio/effect-drop.js";
import { inverseLinear, vector } from "../src/studio/canvas-geometry.js";

describe("delete-selection", () => {
it('removes legal list items and defers minimum-count items in one operation',()=>{
 const Row=defineComponent({id:'row',parameters:{},component:()=>null});const Root=defineComponent({id:'root',parameters:{rows:field.componentList({label:'Rows',component:Row,initialItems:[{},{},{}],minItems:1})},component:()=>null});const schema=discoverComposition(defineComposition({id:'delete',component:Root,width:100,height:100,fps:30,duration:1}));const document=createCompositionDocument(schema),refs=document.instances[document.rootInstanceId].values.rows as InstanceReference[];
 const all=applyCompositionBatch(document,schema,{operations:deleteSelectedInstances(document,schema,refs.map(ref=>ref.$instance)),expectedRevision:0});
 expect(all.instances[all.rootInstanceId].values.rows).toEqual([refs[2]]);expect(all.instances[refs[2].$instance].visible).toBe(false);
 expect(Object.values(all.timeMarkers??{})).toHaveLength(1);
 expect(deleteSelectedInstances(all,schema,[refs[2].$instance])).toEqual([]);
 const operations=deleteSelectedInstances(document,schema,refs.slice(0,2).map(ref=>ref.$instance));const next=applyCompositionBatch(document,schema,{operations,expectedRevision:0});expect(next.revision).toBe(1);expect(next.instances[next.rootInstanceId].values.rows).toEqual([refs[2]]);expect(document.instances[document.rootInstanceId].values.rows).toHaveLength(3);
 expect(()=>deleteSelectedInstances(document,schema,[document.rootInstanceId])).toThrow(/不能删除/);
});
});

describe("duplicate-selection", () => {
it('checks the combined list capacity before duplicating selected objects',()=>{
 const Item=defineComponent({id:'item',parameters:{},component:()=>null}),Root=defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{},{}],maxItems:3})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'duplicate',component:Root,width:100,height:100,fps:30,duration:1})),document=createCompositionDocument(schema),ids=(document.instances[document.rootInstanceId].values.items as InstanceReference[]).map(ref=>ref.$instance);
 expect(()=>duplicateSelectedInstances(document,schema,ids)).toThrow(/上限/);
 const next=applyCompositionBatch(document,schema,{operations:duplicateSelectedInstances(document,schema,[ids[0]]),expectedRevision:0});
 expect(next.instances[next.rootInstanceId].values.items).toHaveLength(3);
 expect(()=>duplicateSelectedInstances(document,schema,[document.rootInstanceId])).toThrow(/列表项/);
});
it('duplicates and removes only the selected ancestor, including its sounds',async()=>{
 const {editCompositionAudio}=await import('@motionharness/core/composition');
 const {deleteSelectedInstances}=await import('../src/studio/delete-selection.js');
 const Item=defineComponent({id:'group',parameters:{},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'nested-selection',component:Root,width:100,height:100,fps:30,duration:1}));
 let document=createCompositionDocument(schema);const id=(document.instances[document.rootInstanceId].values.items as InstanceReference[])[0].$instance;
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:id,asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'},expectedRevision:0});
 const sound=document.instances[id].sounds![0].$instance;
 for(const operation of [duplicateSelectedInstances,deleteSelectedInstances]){
  const operations=operation(document,schema,[id,sound]);expect(operations).toHaveLength(1);
  const soundOnly=applyCompositionBatch(document,schema,{operations:operation(document,schema,[sound]),expectedRevision:document.revision});
  expect(soundOnly.instances[id].sounds??[]).toHaveLength(operation===duplicateSelectedInstances?2:0);
  const next=applyCompositionBatch(document,schema,{operations,expectedRevision:document.revision});
  expect(next.revision).toBe(document.revision+1);
  if(operation===deleteSelectedInstances){expect(next.instances[id]).toBeUndefined();expect(next.instances[sound]).toBeUndefined();}
  else expect(next.instances[next.rootInstanceId].values.items).toHaveLength(2);
 }
});
});

describe("inspector-scope", () => {
it('keeps the selected key owners in properties while curves use the timeline pane',()=>{
 expect(inspectorInstanceIds('root',{instances:[],keys:[{instanceId:'child',keyframeId:'a'},{instanceId:'child',keyframeId:'b'}]},'selection')).toEqual(['child']);
});
it("keeps global edits on the root without disturbing object or keyframe selection", () => {
  for (const selection of [
    { instances: [], keys: [] },
    { instances: ["child"], keys: [] },
    { instances: ["child", "sibling"], keys: [] },
    { instances: ["child"], keys: [{ keyframeId: "key" }] },
  ]) {
    const before = structuredClone(selection);
    expect(inspectorInstanceIds("root", selection, "root")).toEqual(["root"]);
    expect(selection).toEqual(before);
  }
});
it("keeps the project out of the selection inspector", () => {
  expect(inspectorInstanceIds("root", { instances: [], keys: [] }, "selection")).toEqual([]);
  expect(inspectorInstanceIds("root", { instances: ["child"], keys: [] }, "selection")).toEqual(["child"]);
  expect(inspectorInstanceIds("root", { instances: ["child", "other"], keys: [] }, "selection")).toEqual([]);
  expect(inspectorInstanceIds("root", { instances: ["child"], keys: ["key"] }, "selection")).toEqual([]);
});
it('does not expose project parameters through a stale root selection',()=>{expect(inspectorInstanceIds('root',{instances:['root'],keys:[]},'selection')).toEqual([]);expect(inspectorInstanceIds('root',{instances:[],keys:[{instanceId:'root'}]},'selection')).toEqual([]);});
});

describe("effect-drop", () => {
function fixture(count:number){
 const Root=defineComponent({id:"root",parameters:count===0?{}:count===1?{fx:field.effects({label:"Effects",initial:[]})}:{fx:field.effects({label:"First",initial:[]}),other:field.effects({label:"Other",initial:[]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:"drop",component:Root,width:100,height:100,fps:30,duration:2}));
 return {schema,document:createCompositionDocument(schema)};
}
it("resolves only an unambiguous effects contract and pins the drag version",()=>{
 const {schema,document}=fixture(1),id=document.rootInstanceId;
 const raw=JSON.stringify({type:"blur",expectedRevision:0,expectedBuildId:"build"});
 expect(effectDropTarget(document,schema,id,raw,"build")).toEqual({instanceId:id,parameter:"fx",operation:"add",effect:{type:"blur"},expectedRevision:0,expectedBuildId:"build"});
 expect(()=>effectDropTarget({...document,revision:1},schema,id,raw,"build")).toThrow(/工程已变化/);
 expect(()=>effectDropTarget(document,schema,id,raw,"new-build")).toThrow(/工程已变化/);
 for(const count of [0,2]){const f=fixture(count);expect(()=>effectDropTarget(f.document,f.schema,f.document.rootInstanceId,raw,"build")).toThrow(count===0?/未开放/:/多个效果栈/);}
});
it("rejects malformed or unsupported drag payloads before producing a command",()=>{
 const {schema,document}=fixture(1);
 for(const raw of ["not json","null",JSON.stringify({type:"constructor",expectedRevision:0,expectedBuildId:"build"}),JSON.stringify({type:"blur",expectedRevision:"0",expectedBuildId:"build"})])expect(()=>effectDropTarget(document,schema,document.rootInstanceId,raw,"build")).toThrow(/无法识别/);
});
});

describe("composition-canvas", () => {
it("maps screen motion through rotated, nonuniformly scaled parents", () => {
  const parent = { a: 0, b: 2, c: -3, d: 0 };
  const screen = vector(parent, 20, -10);
  const local = vector(inverseLinear(parent), screen.x, screen.y);
  expect(local.x).toBeCloseTo(20); expect(local.y).toBeCloseTo(-10);
  expect(() => inverseLinear({ a: 0, b: 0, c: 1, d: 1 })).toThrow(/singular/);
});
});
