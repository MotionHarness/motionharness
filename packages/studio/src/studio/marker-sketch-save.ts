import {sketchAnchorBounds,type ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerUpdate} from '@motionharness/sdk';
import type {AgentNote} from '../components/agent/AgentInput.js';
import type {MarkerFrameCapture} from './marker-attachments.js';
import {loadMarkerAttachments} from './marker-frame-loader.js';

/** Atomically saves edits to an existing canvas marker's sketch, notes, range,
 * attachments and regenerated annotated screenshot. */
export async function saveEditedSketchMarker({
 marker,
 note,
 compositionSize,
 captureFrame,
 captureFrames,
 command,
 revision,
}: {
 marker: ListedTimeMarker;
 note: AgentNote;
 compositionSize: { width: number; height: number };
 captureFrame?: MarkerFrameCapture;
 captureFrames: boolean;
 command(body: Record<string, unknown>): Promise<unknown>;
 revision: number;
}): Promise<void> {
 // Saving is the only use; keep the marker lane and attachment code out of the
 // editor's startup graph.
 const [{captureMarkerAttachment,markerAttachmentIdentity,savedMarkerAttachments},{markerColor}]=await Promise.all([
  loadMarkerAttachments(),import('../components/timeline/TimeMarkerLane.js'),
 ]);
 const hadSketch = Boolean(marker.sketch?.items.length);
 const nextSketch = note.sketch?.items.length ? note.sketch : undefined;
 const derivedPrevAnchor = hadSketch ? sketchAnchorBounds(marker.sketch, compositionSize) : undefined;
 const anchorWasDerived = Boolean(derivedPrevAnchor && marker.anchor && JSON.stringify(derivedPrevAnchor) === JSON.stringify(marker.anchor));
 const nextAnchor = nextSketch ? sketchAnchorBounds(nextSketch, compositionSize) : anchorWasDerived ? undefined : marker.anchor;
 const nextColor = note.color ?? markerColor(marker);
 let captured;
 if (captureFrames && captureFrame && marker.timeSpace === 'project') {
  captured = await captureMarkerAttachment(captureFrame, note.start ?? marker.start, nextAnchor, undefined, nextColor, nextSketch);
  if (nextSketch && !captured) throw new Error('未能生成标注截图，请重试保存标记。');
 }
 const update: MarkerUpdate = { id: marker.id };
 if (note.notes !== (marker.notes ?? '')) update.notes = note.notes || null;
 if (nextColor !== markerColor(marker)) update.color = nextColor;
 const deleting = marker.intent?.kind === 'delete-instance' || marker.intent?.kind === 'delete-standard-audio';
 if (!deleting && note.onResolve && note.onResolve !== (marker.onResolve ?? 'keep')) update.onResolve = note.onResolve;
 if (marker.start !== undefined) {
  const at = note.start ?? marker.start;
  const duration = note.duration ?? (marker.end === undefined ? 0 : marker.end - marker.start);
  if (at !== marker.start) update.start = at;
  if (at !== marker.start || duration !== (marker.end === undefined ? 0 : marker.end - marker.start)) {
   update.end = duration === 0 ? null : at + duration;
  }
 }
 if (markerAttachmentIdentity(note.attachments) !== markerAttachmentIdentity(savedMarkerAttachments(marker.attachments))) {
  update.attachments = note.attachments.length ? note.attachments.map(item => item.reference) : null;
 }
 if (marker.intent?.kind === 'pro-edit' && note.proControls) {
  update.intent = { kind: 'pro-edit', controls: note.proControls };
 }
 if (JSON.stringify(nextAnchor ?? null) !== JSON.stringify(marker.anchor ?? null)) update.anchor = nextAnchor ?? null;
 if (JSON.stringify(nextSketch ?? null) !== JSON.stringify(marker.sketch ?? null)) update.sketch = nextSketch ?? null;
 if (captured?.reference.kind === 'image') update.screenshot = captured.reference;
 else if (hadSketch && !nextSketch && marker.screenshot) update.screenshot = null;
 if (marker.origin === 'agent') update.origin = 'user';
 const uploads = [...(captured ? [captured] : []), ...note.attachments].flatMap(item => (item.upload ? [item.upload] : []));
 await command({
  operation: 'upsert',
  markers: [update],
  expectedRevision: revision,
  ...(uploads.length ? { attachmentUploads: uploads } : {}),
 });
}
