import { expect, it } from "vitest";
import {
  defineComponent,
  defineComposition,
  discoverComposition,
  field,
} from "@motionharness/sdk";
import { createCompositionDocument } from "@motionharness/core/composition";
import {
  parameterContextKey,
  resolveParameterDraft,
} from "../src/studio/parameter-draft.js";
const schema = discoverComposition(
  defineComposition({
    id: "draft",
    width: 100,
    height: 100,
    fps: 30,
    duration: 3,
    component: defineComponent({
      id: "root",
      parameters: {
        x: field.number({ label: "X", default: 1 }),
        y: field.number({ label: "Y", default: 2 }),
      },
      component: () => null,
    }),
  }),
);
it("previews without mutating saved data and rebases only disjoint unsent field drafts", () => {
  const doc = createCompositionDocument(schema),
    id = doc.rootInstanceId,
    key = parameterContextKey(doc, schema, "b", 0, id, "x"),
    draft = { instanceId: id, parameter: "x", value: 9, contextKey: key };
  const preview = resolveParameterDraft(doc, schema, "b", 0, draft)!;
  expect(preview.instances[id].values.x).toBe(9);
  expect(doc.instances[id].values.x).toBe(1);
  const next = structuredClone(doc);
  next.revision++;
  next.instances[id].values.y = 5;
  expect(
    resolveParameterDraft(next, schema, "b", 0, draft)!.instances[id].values,
  ).toEqual({ x: 9, y: 5 });
  next.instances[id].values.x = 7;
  expect(resolveParameterDraft(next, schema, "b", 0, draft)).toBeUndefined();
  expect(
    resolveParameterDraft(doc, schema, "new-source", 0, draft),
  ).toBeUndefined();
  expect(resolveParameterDraft(doc, schema, "b", 1, draft)).toBeUndefined();
  const timing = structuredClone(doc);
  timing.instances[id].timing.start = 1;
  expect(resolveParameterDraft(timing, schema, "b", 0, draft)).toBeUndefined();
});
