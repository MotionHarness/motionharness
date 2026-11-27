import { expect, it } from "vitest";
import { zipSync } from "fflate";
import { createCompositionPackage, inspectCompositionPackage, readZipArchive } from "../src/index.js";
import {readAudioLayout,readStandardAudioLayout} from '../src/index.js';
const bytes = (text: string) => new TextEncoder().encode(text);
const source = () => [
  { path: "work/mh.json", bytes: bytes('{"version":2,"projectType":"pro","entry":"src/动画.tsx"}') },
  { path: "work/package.json", bytes: bytes('{}') },
  { path: "work/pnpm-lock.yaml", bytes: bytes('lockfileVersion: "9.0"') },
  { path: "work/src/动画.tsx", bytes: bytes('export const unfinished = <') },
];
it('retains v3 time-curve data without changing the archive container version',async()=>{
 const document={version:3,instances:{root:{timeRemap:{keyframes:[{id:'a',time:0,value:0,easing:'sine-in-out',curveSlice:{easing:'sine-in-out',from:0,to:.5,scale:4}},{id:'b',time:2,value:2,easing:'linear'}]}}}};
 const payload=bytes(JSON.stringify(document));const packed=await createCompositionPackage([...source(),{path:'work/document.json',bytes:payload}], 'previewable');
 const opened=await inspectCompositionPackage(packed.bytes);expect(opened.manifest.version).toBe(2);expect(opened.files.get('work/document.json')).toEqual(payload);
});
it("roundtrips incomplete current source without requiring discovery or historical data", async () => {
  const input = source();
  const packed = await createCompositionPackage(input, "unverified");
  const read = await inspectCompositionPackage(packed.bytes);
  expect(read.manifest.workState).toBe("unverified");
  expect([...read.files.keys()].sort()).toEqual(["manifest.json", ...input.map(file => file.path)].sort());
  for (const file of input.filter(file=>file.path!=="work/mh.json")) expect(read.files.get(file.path)).toEqual(file.bytes);
  expect(JSON.parse(new TextDecoder().decode(read.files.get("work/mh.json"))).projectType).toBe("pro");
});
it.each(["work/.mh/history.json", "work/.git/config", "work/node_modules/react/index.js", "work/.MH/recovery.json", "history/a.json", "work/../escape"])("rejects internal or escaping payload %s", async path => {
  await expect(createCompositionPackage([...source(), { path, bytes: bytes("private") }], "unverified")).rejects.toThrow();
});
it("rejects content substitution even when ZIP CRC is recalculated", async () => {
  const packed = await createCompositionPackage(source(), "previewable");
  const files = Object.fromEntries(readZipArchive(packed.bytes).files);
  files["work/src/动画.tsx"] = bytes("replacement");
  await expect(inspectCompositionPackage(zipSync(files))).rejects.toThrow(/size|SHA-256/);
});
it("accepts packages exported before the mh rename", async () => {
  // Pre-rename packages store the config as work/vmg.json with format vmg-react-project.
  const packed = await createCompositionPackage(source(), "unverified");
  const files = Object.fromEntries(readZipArchive(packed.bytes).files);
  files["work/vmg.json"] = files["work/mh.json"];
  delete files["work/mh.json"];
  const declared = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  declared.format = "vmg-react-project"; declared.version=1; delete declared.projectType;
  declared.files = declared.files.map((file: { path: string }) => file.path === "work/mh.json" ? { ...file, path: "work/vmg.json" } : file);
  files["manifest.json"] = bytes(JSON.stringify(declared));
  const read = await inspectCompositionPackage(zipSync(files));
  expect(read.manifest.format).toBe("vmg-react-project");
  expect(JSON.parse(new TextDecoder().decode(read.files.get("work/vmg.json"))).version).toBe(2);
});
it("validates asset identity, required locked dependencies and payload limits", async () => {
  await expect(createCompositionPackage([...source(), { path: "originals/" + "a".repeat(64), bytes: bytes("wrong") }], "unverified")).rejects.toThrow(/identity/);
  await expect(createCompositionPackage(source().filter(file => !file.path.endsWith("pnpm-lock.yaml")), "unverified")).rejects.toThrow(/missing/);
  await expect(createCompositionPackage(source(), "unverified", { maxExpandedBytes: 5 })).rejects.toThrow(/limits/);
});
it('roundtrips a dependency-free Standard project and rejects mismatched type declarations',async()=>{
 const config={version:3,projectType:'standard',runtimeVersion:1,entry:'./scene.js',width:640,height:360,duration:3,fps:30};
 const input=[{path:'work/mh.json',bytes:bytes(JSON.stringify(config))},{path:'work/scene.js',bytes:bytes('export default () => ({prepareFrame(){},dispose(){}})')}];
 const packed=await createCompositionPackage(input,'previewable');
 expect(packed.manifest.projectType).toBe('standard');expect(packed.manifest.version).toBe(2);
 const files=Object.fromEntries(readZipArchive(packed.bytes).files);
 const manifest=JSON.parse(new TextDecoder().decode(files['manifest.json']));manifest.projectType='pro';files['manifest.json']=bytes(JSON.stringify(manifest));
 await expect(inspectCompositionPackage(zipSync(files))).rejects.toThrow(/projectType/);
 await expect(createCompositionPackage([...input,{path:'work/.tmp/render.mp4',bytes:bytes('cache')}],'unverified')).rejects.toThrow(/payload|current work/);
 const dependencies=[...input,{path:'work/package.json',bytes:bytes('{"dependencies":{"three":"0.180.0"}}')}];
 await expect(createCompositionPackage(dependencies,'unverified')).rejects.toThrow(/pnpm-lock/);
});
it('carries optional audio row metadata without adding an authored file or changing the container version',async()=>{
 const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:640,height:360,duration:3,fps:30,audio:[{src:'same.wav',start:0},{src:'same.wav',start:1}]};
 const input=[{path:'work/mh.json',bytes:bytes(JSON.stringify(config))},{path:'work/scene.js',bytes:bytes('export default () => ({prepareFrame(){},dispose(){}})')}];
 const layout={version:1 as const,audioFingerprint:'a'.repeat(64),rows:[1,0]};
 const packed=await createCompositionPackage(input,'unverified',{editor:{standardAudioLayout:layout}});
 const opened=await inspectCompositionPackage(packed.bytes);
 expect(opened.manifest.version).toBe(2);expect(opened.manifest.editor?.standardAudioLayout).toEqual(layout);
 expect([...opened.files.keys()].sort()).toEqual(['manifest.json',...input.map(file=>file.path)].sort());
 expect(opened.files.get('work/mh.json')).toEqual(input[0].bytes);
 const files=Object.fromEntries(readZipArchive(packed.bytes).files);
 const manifest=JSON.parse(new TextDecoder().decode(files['manifest.json']));
 for(const invalid of [undefined,{...layout,version:2},{...layout,rows:[0,2]}]){
  manifest.editor=invalid?{standardAudioLayout:invalid}:undefined;files['manifest.json']=bytes(JSON.stringify(manifest));
  expect((await inspectCompositionPackage(zipSync(files))).manifest.editor).toBeUndefined();
 }
 expect(readStandardAudioLayout({...layout,rows:[null,1]},2)?.rows).toEqual([null,1]);
 expect(readStandardAudioLayout(layout,1)).toBeUndefined();
});
it('carries the per-clip audio layout for either project type and prefers it over legacy rows',async()=>{
 const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:640,height:360,duration:3,fps:30,audio:[{src:'same.wav',start:0}]};
 const input=[{path:'work/mh.json',bytes:bytes(JSON.stringify(config))},{path:'work/scene.js',bytes:bytes('export default () => ({prepareFrame(){},dispose(){}})')}];
 const audioLayout={version:2 as const,clips:[{key:'a1',row:3,source:'s1'},{key:'b2',row:0}]};
 const legacy={version:1 as const,audioFingerprint:'a'.repeat(64),rows:[0]};
 const packed=await createCompositionPackage(input,'unverified',{editor:{audioLayout,standardAudioLayout:legacy}});
 expect(packed.manifest.editor).toEqual({audioLayout});
 expect((await inspectCompositionPackage(packed.bytes)).manifest.editor).toEqual({audioLayout});
 const files=Object.fromEntries(readZipArchive(packed.bytes).files);
 const manifest=JSON.parse(new TextDecoder().decode(files['manifest.json']));
 for(const invalid of [{...audioLayout,version:3},{version:2,clips:[{key:'a',row:-1}]},{version:2,clips:[{key:'a',row:0},{key:'a',row:1}]},{version:2,clips:[{key:'',row:0}]}]){
  manifest.editor={audioLayout:invalid};files['manifest.json']=bytes(JSON.stringify(manifest));
  expect((await inspectCompositionPackage(zipSync(files))).manifest.editor).toBeUndefined();
 }
 expect(readAudioLayout({version:2,clips:[{key:'x',row:1,extra:true}]})).toEqual({version:2,clips:[{key:'x',row:1}]});
});
