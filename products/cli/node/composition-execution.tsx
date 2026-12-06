import { evaluateComponentAction, type ComponentActionRequest } from "@motionharness/core/composition-editor";
import { sampleCompositionOutputs, type BakeRequest } from "@motionharness/core/composition-bake";
import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { AssetReference, Composition, CompositionSchema } from "@motionharness/sdk";
import type { CompositionDocument } from "@motionharness/core/composition";
import { createCompositionFrameScope } from "@motionharness/core/composition-frames";
import { CompositionView } from "@motionharness/core/composition-runtime";
import { createCompositionResources } from "@motionharness/core/composition-resources";
import { compositionAssetReferences } from "@motionharness/core/composition-assets";

class Boundary extends Component<{ children: ReactNode; failure(error: Error): void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.failure(error); }
  render() { return this.state.failed ? null : this.props.children; }
}
export async function mountCompositionHost(options: { composition: Composition<any>; schema: CompositionSchema; buildId: string }) {
  const api = document.querySelector<HTMLMetaElement>('meta[name="mh-api"]')!.content;
  const candidate = document.querySelector<HTMLMetaElement>('meta[name="mh-candidate"]')!.content;
  const response = await fetch(`${api}/candidates/${candidate}`);
  if (!response.ok) throw new Error("Candidate is no longer available");
  const state = await response.json() as { document: CompositionDocument; schema: CompositionSchema; sourceAssets: AssetReference[]; times: number[]; buildId: string; bake?: BakeRequest; action?: ComponentActionRequest };
  if (state.buildId !== options.buildId) throw new Error("Candidate code changed before execution");
  if (JSON.stringify(state.schema) !== JSON.stringify(options.schema)) throw new Error("Declarations changed between discovery and rendering; use deterministic contracts");
  if (state.action) return { actionOperations: evaluateComponentAction(options.composition,options.schema,state.document,state.action) };
  if (state.bake) return { bakedSamples: sampleCompositionOutputs(options.composition,options.schema,state.document,state.bake) };
  const container = document.getElementById("root")!;
  Object.assign(container.style, { width: `${state.document.settings.width}px`, height: `${state.document.settings.height}px`, overflow: "hidden", color: "#e2e8f0", fontFamily: "system-ui", background: "#111827" });
  const resources = createCompositionResources(reference => `${api}/assets/${reference.$asset}`);
  const frames = createCompositionFrameScope();
  const root = createRoot(container);
  let failure: Error | undefined;
  try {
    await resources.prepare(compositionAssetReferences(state.document, options.schema, state.sourceAssets), options.schema.fonts);
    for (const time of state.times) {
      flushSync(() => root.render(<Boundary failure={error => { failure = error; }}>
        <CompositionView {...options} document={state.document} time={time} resources={resources} frames={frames} />
      </Boundary>));
      await frames.wait();
      if (failure) throw failure;
      await Promise.all([...container.querySelectorAll("img")].map(image => image.decode()));
      await document.fonts.ready;
    }
    return { buildId: options.buildId, revision: state.document.revision, times: state.times };
  } finally { root.unmount(); await frames.dispose(); resources.dispose(); }
}
