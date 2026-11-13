import { describe, expect, it } from "vitest";
import { defineComponent, defineComposition, discoverComposition, field, Instance, Layer } from "@motionharness/sdk";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompositionView } from "../src/composition/runtime.js";
import { createCompositionDocument, editCompositionParameter, editCompositionList, evaluateInstanceValues, instanceLocalTime, removeCompositionKeyframe, setCompositionKeyframe, validateCompositionDocument } from "../src/composition/document.js";

function schema(defaultText = "Title") {
  const Title = defineComponent({ id: "title", parameters: { text: field.text({ label: "Text", default: defaultText }), size: field.number({ label: "Size", default: 64, min: 12, max: 240 }) }, component: () => null });
  const Poster = defineComponent({ id: "poster", parameters: {
    main: field.component({ label: "Main", component: Title, initialProps: { text: "Launch" } }),
    sub: field.component({ label: "Sub", component: Title }),
  }, component: () => null });
  return discoverComposition(defineComposition({ id: "poster", component: Poster, width: 1280, height: 720, fps: 30, duration: 3 }));
}
describe("composition documents", () => {
  it("initializes independent children, preserves saved values across defaults, and rejects stale edits", () => {
    let id = 0;
    const original = schema();
    const doc = createCompositionDocument(original, () => String(++id));
    expect(Object.keys(doc.instances)).toHaveLength(3);
    const edited = editCompositionParameter(doc, original, { instanceId: "3", parameter: "text", value: "Changed", expectedRevision: 0 });
    expect(edited.instances["2"].values.text).toBe("Launch");
    expect(doc.instances["3"].values.text).toBe("Title");
    const saved = JSON.parse(JSON.stringify(edited));
    validateCompositionDocument(saved, schema("New default"));
    expect(saved.instances["3"].values.text).toBe("Changed");
    expect(createCompositionDocument(schema("New default"), () => String(++id)).instances["6"].values.text).toBe("New default");
    expect(() => editCompositionParameter(edited, original, { instanceId: "3", parameter: "text", value: "Stale", expectedRevision: 0 })).toThrow(/changed/);
    expect(() => editCompositionParameter(doc, original, { instanceId: "3", parameter: "size", value: 1, expectedRevision: 0 })).toThrow(/Invalid parameter/);
  });
  it("rejects shared ownership, dangling references and unowned instances", () => {
    let id = 0;
    const contract = schema();
    const doc = createCompositionDocument(contract, () => String(++id));
    doc.instances["1"].values.sub = { $instance: "2" };
    expect(() => validateCompositionDocument(doc, contract)).toThrow(/multiple owners/);
    doc.instances["1"].values.sub = { $instance: "missing" };
    expect(() => validateCompositionDocument(doc, contract)).toThrow(/Missing/);
    doc.instances["1"].values.sub = { $instance: "3" };
    doc.instances.extra = structuredClone(doc.instances["2"]);
    expect(() => validateCompositionDocument(doc, contract)).toThrow(/unowned/);
  });
  it("edits static values until the first keyframe, then edits the current local-time keyframe", () => {
    const contract = schema(); contract.components.title.parameters.size.animatable = true;
    contract.components.poster.parameters.sub.timing = { start: 2, duration: 3 };
    let id = 0, doc = createCompositionDocument(contract, () => String(++id));
    expect(instanceLocalTime(doc, contract, "3", 2.5)).toBe(.5);
    doc = editCompositionParameter(doc, contract, { instanceId: "3", parameter: "size", value: 40, expectedRevision: doc.revision });
    expect(doc.instances["3"].tracks.size).toBeUndefined();
    doc = setCompositionKeyframe(doc, contract, { instanceId: "3", parameter: "size", value: 20, time: 2, expectedRevision: doc.revision });
    doc = setCompositionKeyframe(doc, contract, { instanceId: "3", parameter: "size", value: 100, time: 3, expectedRevision: doc.revision });
    expect(evaluateInstanceValues(doc.instances["3"], contract, .5).size).toBe(60);
    doc = editCompositionParameter(doc, contract, { instanceId: "3", parameter: "size", value: 70, time: 2.5, expectedRevision: doc.revision });
    expect(doc.instances["3"].tracks.size.keyframes.map(frame => [frame.time, frame.value])).toEqual([[0, 20], [.5, 70], [1, 100]]);
    doc = editCompositionParameter(doc, contract, { instanceId: "3", parameter: "size", value: 72, time: 2.5, expectedRevision: doc.revision });
    expect(doc.instances["3"].tracks.size.keyframes).toHaveLength(3);
    expect(doc.instances["3"].values.size).toBe(40);
    expect(() => editCompositionParameter(doc, contract, { instanceId: "3", parameter: "size", value: 72, expectedRevision: doc.revision })).toThrow(/explicit project time/);
    doc.settings.fps = 60;
    expect(evaluateInstanceValues(doc.instances["3"], contract, .5).size).toBe(72);
    for (const frame of [...doc.instances["3"].tracks.size.keyframes]) {
      const before = evaluateInstanceValues(doc.instances["3"], contract, .5).size;
      const last = doc.instances["3"].tracks.size.keyframes.length === 1;
      doc = removeCompositionKeyframe(doc, contract, { instanceId: "3", parameter: "size", keyframeId: frame.id, time: 2.5, expectedRevision: doc.revision });
      if (last) expect(doc.instances["3"].values.size).toBe(before);
    }
    expect(doc.instances["3"].tracks.size).toBeUndefined();
  });
  it("copies default animations only on creation and keeps each instance's keys independent", () => {
    const contract = schema();
    contract.components.title.parameters.size.animatable = true;
    contract.components.title.parameters.size.defaultAnimation = { keyframes: [{ time: 0, value: 12 }, { time: 1, value: 100, easing: "ease-out" }] };
    let id = 0;
    const doc = createCompositionDocument(contract, () => String(++id));
    expect(doc.instances["2"].tracks.size.keyframes[0].id).not.toBe(doc.instances["3"].tracks.size.keyframes[0].id);
    contract.components.title.parameters.size.defaultAnimation.keyframes[1].value = 200;
    validateCompositionDocument(doc, contract);
    expect(evaluateInstanceValues(doc.instances["3"], contract, 1).size).toBe(100);
    expect(evaluateInstanceValues(doc.instances["3"], contract, -1).size).toBe(12);
  });
  it("list reorder retains subtree identity and keys, while duplication clones the whole owned subtree", () => {
    const Title = defineComponent({ id: "title", parameters: { text: field.text({ label: "Text", default: "Default" }), reveal: field.number({ label: "Reveal", default: 1, animatable: true, defaultAnimation: { keyframes: [{ time: 0, value: 0 }, { time: 1, value: 1 }] } }) }, component: () => null });
    const Card = defineComponent({ id: "card", parameters: { title: field.component({ label: "Title", component: Title }) }, component: () => null });
    const Root = defineComponent({ id: "root", parameters: { cards: field.componentList({ label: "Cards", component: Card, minItems: 1, maxItems: 3, initialItems: [{}, {}] }) }, component: () => null });
    const contract = discoverComposition(defineComposition({ id: "list", component: Root, width: 800, height: 450, fps: 30, duration: 3 }));
    let id = 0, doc = createCompositionDocument(contract, () => String(++id));
    const before = structuredClone(doc.instances["3"]);
    doc = editCompositionList(doc, contract, { ownerId: "1", parameter: "cards", operation: "move", instanceId: "2", index: 1, expectedRevision: doc.revision });
    expect(doc.instances["1"].values.cards).toEqual([{ $instance: "4" }, { $instance: "2" }]);
    expect(doc.instances["3"]).toEqual(before);
    doc = editCompositionList(doc, contract, { ownerId: "1", parameter: "cards", operation: "duplicate", instanceId: "2", expectedRevision: doc.revision });
    const copied = (doc.instances["1"].values.cards as { $instance: string }[])[2].$instance;
    const copiedTitle = (doc.instances[copied].values.title as { $instance: string }).$instance;
    expect(copied).not.toBe("2"); expect(copiedTitle).not.toBe("3");
    expect(doc.instances[copiedTitle].tracks.reveal.keyframes[0].id).not.toBe(before.tracks.reveal.keyframes[0].id);
    doc = editCompositionParameter(doc, contract, { instanceId: copiedTitle, parameter: "text", value: "Copy", expectedRevision: doc.revision });
    expect(doc.instances["3"].values.text).toBe("Default");
    expect(() => editCompositionList(doc, contract, { ownerId: "1", parameter: "cards", operation: "add", expectedRevision: doc.revision })).toThrow(/Invalid component list/);
    doc = editCompositionList(doc, contract, { ownerId: "1", parameter: "cards", operation: "remove", instanceId: copied, expectedRevision: doc.revision });
    expect(doc.instances[copiedTitle]).toBeUndefined();
    expect(doc.instances["3"]).toEqual(before);
  });
  it("keeps transforms independent and evaluates their numeric axes on one parameter track", () => {
    const Box = defineComponent({ id: "box", parameters: { placement: field.transform({ label: "Placement", animatable: true }) }, component: () => null });
    const Root = defineComponent({ id: "root", parameters: { a: field.component({ label: "A", component: Box }), b: field.component({ label: "B", component: Box }) }, component: () => null });
    const contract = discoverComposition(defineComposition({ id: "transforms", component: Root, width: 800, height: 450, fps: 30, duration: 3 }));
    let id = 0, doc = createCompositionDocument(contract, () => String(++id));
    const origin = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 };
    const target = { x: 100, y: 40, scaleX: 2, scaleY: 3, rotation: 90 };
    expect(doc.instances["2"].values.placement).not.toBe(doc.instances["3"].values.placement);
    doc = setCompositionKeyframe(doc, contract, { instanceId: "2", parameter: "placement", time: 0, value: origin, expectedRevision: doc.revision });
    doc = setCompositionKeyframe(doc, contract, { instanceId: "2", parameter: "placement", time: 1, value: target, expectedRevision: doc.revision });
    target.x = 999;
    expect(evaluateInstanceValues(doc.instances["2"], contract, .5).placement).toEqual({ x: 50, y: 20, scaleX: 1.5, scaleY: 2, rotation: 45 });
    doc = editCompositionParameter(doc, contract, { instanceId: "2", parameter: "placement", time: .5, value: { ...origin, x: 70 }, expectedRevision: doc.revision });
    expect(doc.instances["2"].tracks.placement.keyframes).toHaveLength(3);
    expect(doc.instances["3"].values.placement).toEqual(origin);
    for (const scaleX of [0, -1]) {
      const edited = editCompositionParameter(doc, contract, { instanceId: "3", parameter: "placement", value: { ...origin, scaleX }, expectedRevision: doc.revision });
      expect(edited.instances["3"].values.placement).toEqual({...origin, scaleX});
    }
    expect(() => editCompositionParameter(doc, contract, { instanceId: "3", parameter: "placement", value: { ...origin, scaleX: Infinity }, expectedRevision: doc.revision })).toThrow();
  });
  it("renders ordinary JSX definitions without borrowing editable ownership from their parent", () => {
    const Box = defineComponent({ id: "box", parameters: { x:field.number({label:"X",default:0,animatable:true}),placement: field.transform({ label: "Placement" }) },
      component: ({ placement }) => createElement(Layer, { value:placement,bindings:{x:"x"} }, "Box"),
    });
    const Root = defineComponent({ id: "root", parameters: { box: field.component({ label: "Box", component: Box }) },
      component: ({ box }) => createElement(Fragment, null,
        createElement(Instance, { value: box }),
        createElement(Box, { x:50,placement: { x: 50, y: 0, scaleX: 1, scaleY: 1, rotation: 0 } })),
    });
    const composition = defineComposition({ id: "ownership", component: Root, width: 800, height: 450, fps: 30, duration: 3 });
    const contract = discoverComposition(composition), document = createCompositionDocument(contract);
    const html = renderToStaticMarkup(createElement(CompositionView, { composition, schema: contract, document, time: 1 }));
    expect(html.match(/data-mh-layer=/g)).toHaveLength(1);
    expect(html).toContain("translate(50px, 0px)");
    expect(Object.keys(document.instances)).toHaveLength(2);
  });
});

it('computed Layer transforms render without exposing a canvas mutation target', () => {
  const Box=defineComponent({id:'computed',parameters:{placement:field.transform({label:'Placement',default:{x:20}})},component({placement}){return createElement(Layer,{value:{...placement,x:placement.x+10},editable:false},'Computed');}});
  const composition=defineComposition({id:'computed',component:Box,width:100,height:100,fps:30,duration:1}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
  const html=renderToStaticMarkup(createElement(CompositionView,{composition,schema,document,time:0}));
  expect(html).toContain('translate(30px');expect(html).toContain('data-mh-readonly');expect(html).toContain(`data-mh-owner="${document.rootInstanceId}"`);expect(html).not.toContain('data-mh-parameter=');
});
