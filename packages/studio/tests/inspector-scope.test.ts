import { expect, it } from "vitest";
import { inspectorInstanceIds } from "../src/studio/inspector-scope.js";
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
