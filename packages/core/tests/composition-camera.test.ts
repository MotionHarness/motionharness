import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  defineComponent,
  defineComposition,
  discoverComposition,
} from "@motionharness/sdk";
import {
  createCompositionDocument,
  editCompositionParameter,
  setCompositionKeyframe,
  instanceLocalTime,
  validateCompositionDocument,
} from "../src/composition/document.js";
import {
  editCompositionCamera,
  evaluateCompositionCamera,
  cameraStyle,
} from "../src/composition/camera.js";
import { CompositionView } from "../src/composition/runtime.js";
import { resetCompositionDefaults } from "../src/composition/reset.js";
const composition = defineComposition({
  id: "camera-test",
  width: 320,
  height: 180,
  fps: 30,
  duration: 3,
  component: defineComponent({
    id: "root",
    parameters: {},
    component: () =>
      createElement(
        "div",
        { style: { position: "absolute", left: 10 } },
        "Content",
      ),
  }),
});
const schema = discoverComposition(composition);
it("creates a camera lazily and shares normal parameter, keyframe and reset operations", () => {
  const initial = createCompositionDocument(schema);
  expect(initial.cameraInstanceId).toBeUndefined();
  expect(Object.keys(initial.instances)).toHaveLength(1);
  expect(evaluateCompositionCamera(initial, schema, 0)).toEqual({
    zoom: 1,
    x: 0,
    y: 0,
    rotation: 0,
  });
  let doc = editCompositionCamera(initial, schema, {
    operation: "set",
    parameter: "x",
    value: 20,
    time: 0,
    expectedRevision: 0,
  });
  const id = doc.cameraInstanceId!;
  expect(doc.revision).toBe(1);
  expect(initial.cameraInstanceId).toBeUndefined();
  expect(instanceLocalTime(doc, schema, id, 1.5)).toBe(1.5);
  doc = setCompositionKeyframe(doc, schema, {
    instanceId: id,
    parameter: "zoom",
    time: 0,
    expectedRevision: 1,
  });
  doc = editCompositionParameter(doc, schema, {
    instanceId: id,
    parameter: "zoom",
    value: 2,
    time: 1,
    expectedRevision: 2,
  });
  expect(evaluateCompositionCamera(doc, schema, 0.5)).toEqual({
    zoom: 1.5,
    x: 20,
    y: 0,
    rotation: 0,
  });
  expect(doc.cameraInstanceId).toBe(id);
  const html = renderToStaticMarkup(
    createElement(CompositionView, {
      composition,
      schema,
      document: doc,
      time: 0.5,
    }),
  );
  expect(html).toContain(`data-mh-camera="${id}"`);
  expect(html).toContain("translate(20px, 0px) rotate(0deg) scale(1.5)");
  expect(html).toContain("position:absolute;left:10px");
  const reset = resetCompositionDefaults(doc, schema, {
    parameters: [{ instanceId: id, parameter: "zoom" }],
    expectedRevision: 3,
  });
  expect(evaluateCompositionCamera(reset, schema, 0.5).zoom).toBe(1);
  expect(reset.instances[id].tracks.zoom).toBeUndefined();
  const restored = JSON.parse(JSON.stringify(doc));
  validateCompositionDocument(restored, schema);
  expect(evaluateCompositionCamera(restored, schema, 0.5).zoom).toBe(1.5);
});
it("rejects invalid camera values atomically and supports reset/removal without replacing content identities", () => {
  const doc = createCompositionDocument(schema),
    added = editCompositionCamera(doc, schema, {
      operation: "add",
      expectedRevision: 0,
    });
  expect(() =>
    editCompositionCamera(added, schema, {
      operation: "set",
      parameter: "zoom",
      value: 0,
      expectedRevision: 1,
    }),
  ).toThrow();
  expect(added.instances[added.cameraInstanceId!].values.zoom).toBe(1);
  const reset = editCompositionCamera(added, schema, {
    operation: "reset",
    expectedRevision: 1,
  });
  const removed = editCompositionCamera(reset, schema, {
    operation: "remove",
    expectedRevision: 2,
  });
  expect(removed.cameraInstanceId).toBeUndefined();
  expect(removed.rootInstanceId).toBe(doc.rootInstanceId);
  expect(Object.keys(removed.instances)).toEqual(Object.keys(doc.instances));
  expect(cameraStyle({ zoom: 2, x: 30, y: -20, rotation: 15 }).transform).toBe(
    "translate(30px, -20px) rotate(15deg) scale(2)",
  );
});
