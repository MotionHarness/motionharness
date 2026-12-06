import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CaptureSurface } from "@motionharness/renderer/capture-surface";
import { createElementCaptureRenderer, createElementCaptureScene } from "@motionharness/renderer/element-capture-renderer";
import type { MhExportSurfaceAdapter } from "@motionharness/renderer/types";
import { createCompositionFrameScope } from "@motionharness/core/composition-frames";
import { CompositionView } from "@motionharness/core/composition-runtime";
import type { CompositionDocument } from "@motionharness/core/composition";
import type { Composition, CompositionSchema } from "@motionharness/sdk";
import type { AssetReference } from "@motionharness/sdk";
import { createCompositionResources } from "@motionharness/core/composition-resources";
import { compositionAssetReferences } from "@motionharness/core/composition-assets";

export async function mountCompositionHost(options: { composition: Composition<any>; schema: CompositionSchema }) {
  const api = document.querySelector<HTMLMetaElement>('meta[name="mh-api"]')!.content;
  const { document: snapshot, sourceAssets } = await (await fetch(`${api}/state`)).json() as { document: CompositionDocument; sourceAssets: AssetReference[] };
  const frames = createCompositionFrameScope();
  const resources = createCompositionResources(reference => `${api}/assets/${reference.$asset}`);
  await resources.prepare(compositionAssetReferences(snapshot, options.schema, sourceAssets));
  window.addEventListener("pagehide", () => resources.dispose(), { once: true });
  const captureTime = Number(new URLSearchParams(location.search).get("time") ?? 0.8);
  const outputWidth = Number(new URLSearchParams(location.search).get("width") ?? 800);
  const outputHeight = Number(new URLSearchParams(location.search).get("height") ?? 450);
  if (!Number.isFinite(captureTime) || captureTime < 0 || captureTime >= snapshot.settings.duration) throw new Error("Invalid capture proof time");
  function Probe() {
    const surface = useRef<MhExportSurfaceAdapter>(null);
    const [status, setStatus] = useState("ready");
    const [used, setUsed] = useState(false);
    const [action, setAction] = useState<null | (() => void)>(null);
    const start = async () => {
      setUsed(true);
      try {
        const scene = createElementCaptureScene(surface.current!, { logicalWidth: snapshot.settings.width, logicalHeight: snapshot.settings.height, release: async () => { await frames.dispose(); resources.dispose(); } });
        const job = createElementCaptureRenderer().createJob(scene, { format: "png", width: outputWidth, height: outputHeight, fps: 30, start: captureTime, duration: 1 / 30, quality: "high" });
        const unsubscribe = job.subscribe(() => {
          const state = job.read(); setStatus(state.phase);
          setAction(state.action ? () => () => job.performAction(state.action!.id) : null);
        });
        job.start();
        const outcome = await job.done;
        unsubscribe();
        if (outcome.status !== "completed") throw new Error(JSON.stringify(outcome));
        const url = URL.createObjectURL(outcome.artifact.blob);
        const link = document.createElement("a"); link.href = url; link.download = "composition.png"; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setStatus("completed");
      } catch (error) { setStatus(`failed: ${String(error)}`); }
    };
    return <>
      <div style={{ position: "fixed", bottom: 20, right: 20, zIndex: 999, padding: 20, background: "white" }}>
        <output>{status}</output><button disabled={used} onClick={() => void start()}>Capture PNG</button>
        {action && <button onClick={action}>Allow capture</button>}
      </div>
      <CaptureSurface ref={surface} width={snapshot.settings.width} height={snapshot.settings.height}
        prepareFrame={async () => { await frames.wait(); await Promise.all([...document.querySelectorAll<HTMLImageElement>('[data-mh-export-surface] img')].map(image => image.decode())); await document.fonts.ready;
          document.body.dataset.mhCanvasWidths = JSON.stringify([...document.querySelectorAll<HTMLCanvasElement>('[data-mh-export-surface] canvas[data-mh-canvas]')].map(canvas => canvas.width)); }}
        renderRuntime={({ time }) => <CompositionView {...options} document={snapshot} time={time} resources={resources} frames={frames} />} />
    </>;
  }
  createRoot(document.getElementById("root")!).render(<Probe />);
}
