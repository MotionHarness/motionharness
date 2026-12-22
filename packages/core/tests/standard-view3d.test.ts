import { describe, expect, it } from 'vitest';
import { readPreviewReply, validPreviewTarget, validViewport3DPose, validViewport3DReceipt } from '../src/standard/preview-protocol.js';

describe('Standard 3D viewport preview protocol', () => {
  it('validates 3D poses, receipts, targets, and preview replies', () => {
    const pose = { position: [3, 2, 5] as const, target: [0, 0, 0] as const, up: [0, 1, 0] as const, fov: 50 };
    expect(validViewport3DPose(pose)).toBe(true);
    expect(validViewport3DPose({ position: [NaN, 0, 0], target: [0, 0, 0] })).toBe(false);

    const receipt = {
      supported: true,
      camera: {
        position: [0, 1, 4] as const,
        target: [0, 0, 0] as const,
        up: [0, 1, 0] as const,
        fov: 50,
        aspect: 16 / 9,
        near: 0.1,
        far: 1000,
      },
    };
    expect(validViewport3DReceipt(receipt)).toBe(true);

    expect(validPreviewTarget({ id: 1, epoch: 0, revision: 1, time: 0.5, view3dOverride: pose })).toBe(true);
    expect(validPreviewTarget({ id: 1, epoch: 0, revision: 1, time: 0.5, view3dOverride: null })).toBe(true);

    const reply = readPreviewReply({
      type: 'frame',
      presented: true,
      frame: { id: 1, epoch: 0, revision: 1, time: 0.5, buildId: 'b1', generation: 'g1', view3d: receipt },
    });
    expect(reply?.type).toBe('frame');
    if (reply?.type === 'frame') {
      expect(reply.frame.view3d).toEqual(receipt);
    }
  });
});
