import { lazyFeature } from '../../studio/lazy-feature.js';

export const AgentInput = lazyFeature(async () => (await import('../agent/AgentInput.js')).AgentInput);
export const PointingGuide = lazyFeature(async () => (await import('../agent/PointOverlay.js')).PointingGuide);
export const PendingPoint = lazyFeature(async () => (await import('../agent/PointOverlay.js')).PendingPoint);
export const PendingTimelineNote = lazyFeature(async () => (await import('../agent/PointOverlay.js')).PendingTimelineNote);
export const CanvasMarkers = lazyFeature(async () => (await import('../canvas/CanvasMarkers.js')).CanvasMarkers);
export const ProSplitEditor = lazyFeature(async () => (await import('../canvas/ProSplitMarkers.js')).ProSplitEditor);
export const TimeMarkerLane = lazyFeature(async () => (await import('../timeline/TimeMarkerLane.js')).TimeMarkerLane);
export const TimeMarkerEditor = lazyFeature(async () => (await import('../timeline/TimeMarkerEditor.js')).TimeMarkerEditor);
export const MarkerQuickEdit = lazyFeature(async () => (await import('./MarkerQuickEdit.js')).MarkerQuickEdit);
export const MarkerSketchEditorOverlay = lazyFeature(async () => (await import('./MarkerSketch.js')).MarkerSketchEditorOverlay);
