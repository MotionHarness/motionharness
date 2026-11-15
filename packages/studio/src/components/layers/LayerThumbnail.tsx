import { useEffect, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { useStudioI18n } from '../../lib/i18n.js';
import { layerSnapshotHeight, layerSnapshotWidth, useLayerSnapshots } from './LayerSnapshots.js';

export function LayerThumbnail({ instanceId }: { instanceId: string }) {
  const { text } = useStudioI18n(), snapshots = useLayerSnapshots();
  const canvas = useRef<HTMLCanvasElement>(null), [available, setAvailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void snapshots.load(instanceId).then(image => {
      if (controller.signal.aborted || !canvas.current) return;
      const output = canvas.current, context = output.getContext('2d');
      if (!context) return;
      output.width = layerSnapshotWidth; output.height = layerSnapshotHeight;
      context.drawImage(image, 0, 0);
      setAvailable(true);
    }, () => { if (!controller.signal.aborted) setAvailable(false); });
    return () => controller.abort();
  }, [instanceId, snapshots]);
  return <span className="studio-layer-thumbnail" aria-hidden="true">
    <canvas ref={canvas} style={{ display: available ? 'block' : 'none' }}/>
    {!available && <span className="studio-layer-thumbnail-empty"><ImageOff/><small>{text('暂无预览')}</small></span>}
  </span>;
}
