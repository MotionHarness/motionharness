import { expect, it } from "vitest";
import { defineComponent, defineComposition, discoverComposition, field } from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import { effectDropTarget } from "../src/studio/effect-drop.js";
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
