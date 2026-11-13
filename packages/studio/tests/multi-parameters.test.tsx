// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  defineComponent,
  defineComposition,
  discoverComposition,
  field,
} from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import {
  applyCompositionBatch,
  type CompositionOperation,
} from "@motionharness/core/composition-commands";
import { MultiParameterPanel, commonParameters } from "../src/components/parameters/MultiParameterPanel.js";
import {
  resolveParameterDraft,
  type ParameterDraft,
} from "../src/studio/parameter-draft.js";
afterEach(cleanup);
const Child = defineComponent({
  id: "child",
  parameters: {
    amount: field.number({ label: "数量", default: 1, animatable: true }),
  },
  component: () => null,
});
const Root = defineComponent({
  id: "root",
  parameters: {
    a: field.component({ label: "A", component: Child }),
    b: field.component({
      label: "B",
      component: Child,
      initialProps: { amount: 2 },
    }),
  },
  component: () => null,
});
const schema = discoverComposition(
  defineComposition({
    id: "multi",
    component: Root,
    width: 100,
    height: 100,
    fps: 30,
    duration: 3,
  }),
);
it("previews mixed values together and commits one atomic batch while preserving per-target animation", async () => {
  const document = createCompositionDocument(schema),
    ids = Object.keys(document.instances).filter(
      (id) => document.instances[id].componentId === "child",
    );
  document.instances[ids[1]].tracks.amount = {
    keyframes: [{ id: "key", time: 0, value: 2, easing: "linear" }],
  };
  const preview = vi.fn(),
    commit = vi.fn(async (_operations: CompositionOperation[]) => {});
  render(
    <MultiParameterPanel
      document={document}
      schema={schema}
      ids={ids}
      time={1}
      epoch="build"
      pause={() => {}}
      preview={preview}
      commit={commit}
    />,
  );
  const input = screen.getByRole("spinbutton", { name: "数量" });
  expect((input as HTMLInputElement).placeholder).toBe("多个值");
  act(() => input.focus());
  fireEvent.change(input, { target: { value: "7" } });
  const draft = preview.mock.lastCall![0] as ParameterDraft;
  const candidate = resolveParameterDraft(document, schema, "build", 1, draft)!;
  expect(candidate.instances[ids[0]].values.amount).toBe(7);
  expect(candidate.instances[ids[1]].tracks.amount!.keyframes).toHaveLength(2);
  expect(document.instances[ids[0]].values.amount).toBe(1);
  const conflicting = structuredClone(document);
  conflicting.instances[ids[1]].values.amount = 9;
  expect(
    resolveParameterDraft(conflicting, schema, "build", 1, draft),
  ).toBeUndefined();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
  const result = applyCompositionBatch(document, schema, {
    expectedRevision: document.revision,
    operations: commit.mock.calls[0][0],
  });
  expect(result.revision).toBe(document.revision + 1);
  expect(result.instances[ids[0]].values.amount).toBe(7);
  expect(
    result.instances[ids[1]].tracks.amount!.keyframes.find(
      (key) => key.time === 1,
    )?.value,
  ).toBe(7);
});

it('only offers conditional fields when they apply to every selected instance',()=>{
 const Item=defineComponent({id:'conditional',parameters:{kind:field.select({label:'Kind',default:'text',options:[{label:'Text',value:'text'},{label:'Shape',value:'shape'}]}),text:field.text({label:'Text',default:'Saved text',visibleWhen:{kind:['text']}}),opacity:field.number({label:'Opacity',default:1})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{kind:'text'},{kind:'shape'}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'conditional',component:Root,width:100,height:100,fps:30,duration:3})),document=createCompositionDocument(schema);
 const ids=(document.instances[document.rootInstanceId].values.items as Array<{$instance:string}>).map(ref=>ref.$instance);
 expect(commonParameters(document,schema,ids).map(([name])=>name)).toEqual(['kind','opacity']);
 document.instances[ids[1]].values.kind='text';
 expect(commonParameters(document,schema,ids).map(([name])=>name)).toContain('text');
 expect(document.instances[ids[1]].values.text).toBe('Saved text');
});
