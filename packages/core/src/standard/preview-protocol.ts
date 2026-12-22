import type { StandardAudioTrack, StandardValues, Viewport3DCameraReport, Viewport3DPose } from '@motionharness/sdk/standard';
import { isValidStandardValues } from './values.js';

export interface Viewport3DReceipt {
  supported: boolean;
  camera?: Viewport3DCameraReport;
}

export interface PreviewTarget {
  id: number;
  epoch: number;
  revision: number;
  time: number;
  nativeVideoPlaying?: boolean;
  values?: StandardValues;
  view3d?: Viewport3DPose | null;
}
export interface PreviewReceipt {
  id: number;
  epoch: number;
  revision: number;
  time: number;
  nativeVideoPlaying?: boolean;
  buildId: string;
  generation: string;
  view3d?: Viewport3DReceipt;
}
export interface WirePreviewTarget extends PreviewReceipt {
  values?: StandardValues;
  view3dOverride?: Viewport3DPose | null;
}
export type PreviewReply =
  | { type: 'frame'; frame: PreviewReceipt; presented: boolean }
  | { type: 'error'; frame: PreviewReceipt; message: string };
export const previewProtocol = 'mh-standard-preview-v1';
export const standardStudioProtocol = 'mh-standard-studio-v1';

function validVec3(value: unknown): value is readonly [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
}

export function validViewport3DPose(value: unknown): value is Viewport3DPose {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const pose = value as Record<string, unknown>;
  return validVec3(pose.position) && validVec3(pose.target)
    && (pose.up === undefined || validVec3(pose.up))
    && (pose.fov === undefined || (typeof pose.fov === 'number' && Number.isFinite(pose.fov) && pose.fov > 0 && pose.fov < 180))
    && (pose.near === undefined || (typeof pose.near === 'number' && Number.isFinite(pose.near) && pose.near > 0))
    && (pose.far === undefined || (typeof pose.far === 'number' && Number.isFinite(pose.far) && pose.far > 0));
}

export function validViewport3DCameraReport(value: unknown): value is Viewport3DCameraReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const report = value as Record<string, unknown>;
  return validVec3(report.position) && validVec3(report.target) && validVec3(report.up)
    && typeof report.fov === 'number' && Number.isFinite(report.fov) && report.fov > 0 && report.fov < 180
    && typeof report.aspect === 'number' && Number.isFinite(report.aspect) && report.aspect > 0
    && typeof report.near === 'number' && Number.isFinite(report.near) && report.near > 0
    && typeof report.far === 'number' && Number.isFinite(report.far) && report.far > report.near;
}

export function validViewport3DReceipt(value: unknown): value is Viewport3DReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const receipt = value as Record<string, unknown>;
  return typeof receipt.supported === 'boolean'
    && (receipt.camera === undefined || validViewport3DCameraReport(receipt.camera));
}

export function validPreviewTarget(value: unknown): value is PreviewTarget {
  if (!value || typeof value !== 'object') return false;
  const target = value as PreviewTarget & { view3dOverride?: unknown };
  return Number.isSafeInteger(target.id) && target.id >= 0
    && Number.isSafeInteger(target.epoch) && target.epoch >= 0
    && Number.isSafeInteger(target.revision) && target.revision >= 0
    && Number.isFinite(target.time) && target.time >= 0
    && (target.nativeVideoPlaying === undefined || typeof target.nativeVideoPlaying === 'boolean')
    && (target.values === undefined || isValidStandardValues(target.values))
    && (target.view3dOverride === undefined || target.view3dOverride === null || validViewport3DPose(target.view3dOverride));
}

export function previewReceipt(target: WirePreviewTarget, view3d?: Viewport3DReceipt): PreviewReceipt {
  return {
    id: target.id,
    epoch: target.epoch,
    revision: target.revision,
    time: target.time,
    buildId: target.buildId,
    generation: target.generation,
    ...(typeof target.nativeVideoPlaying === 'boolean' ? { nativeVideoPlaying: target.nativeVideoPlaying } : {}),
    ...(view3d !== undefined ? { view3d } : {}),
  };
}

export function readPreviewReply(value: unknown): PreviewReply | undefined {
  if (!value || typeof value !== 'object') return;
  const reply = value as Record<string, unknown>, frame = reply.frame as Record<string, unknown> | undefined;
  if (!validPreviewTarget(frame) || typeof frame.buildId !== 'string' || typeof frame.generation !== 'string') return;
  if (frame.view3d !== undefined && !validViewport3DReceipt(frame.view3d)) return;
  const receipt: PreviewReceipt = { id: frame.id as number, epoch: frame.epoch as number, revision: frame.revision as number, time: frame.time as number, buildId: frame.buildId, generation: frame.generation,
    ...(typeof frame.nativeVideoPlaying === 'boolean' ? {nativeVideoPlaying: frame.nativeVideoPlaying} : {}),
    ...(frame.view3d !== undefined ? { view3d: frame.view3d } : {}) };
  if (reply.type === 'frame' && typeof reply.presented === 'boolean') return { type: 'frame', frame: receipt, presented: reply.presented };
  if (reply.type === 'error' && typeof reply.message === 'string') return { type: 'error', frame: receipt, message: reply.message.slice(0, 4096) };
}

const audioNumbers = ['start', 'duration', 'offset', 'volume', 'pan', 'fadeIn', 'fadeOut'] as const;
export function readStandardAudioDeclarations(value: unknown, base: string): StandardAudioTrack[] {
  if (!Array.isArray(value) || value.length > 64) throw new Error('Invalid template audio declarations');
  const root = new URL(base);
  if (!root.pathname.endsWith('/')) throw new Error('Template runtime base must be a directory');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid template audio declaration');
    const input = item as Record<string, unknown>;
    if (typeof input.src !== 'string' || input.src.length > 2048) throw new Error('Invalid template audio source');
    const source = new URL(input.src, root);
    if (source.origin !== root.origin || !source.pathname.startsWith(root.pathname) || source.username || source.password) throw new Error('Template audio must come from the template runtime');
    const track: StandardAudioTrack = { src: source.href };
    for (const key of audioNumbers) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== 'number' || !Number.isFinite(input[key])) throw new Error(`Invalid template audio ${key}`);
      track[key] = input[key] as number;
    }
    if (input.stream !== undefined) {
      if (!Number.isSafeInteger(input.stream) || (input.stream as number) < 0) throw new Error('Invalid template audio stream');
      track.stream = input.stream as number;
    }
    for (const key of ['loop', 'muted'] as const) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== 'boolean') throw new Error(`Invalid template audio ${key}`);
      track[key] = input[key] as boolean;
    }
    if (input.referenceId !== undefined) {
      if (typeof input.referenceId !== 'string' || input.referenceId.length > 256) throw new Error('Invalid template audio reference');
      return { ...track, referenceId: input.referenceId };
    }
    return track;
  });
}
