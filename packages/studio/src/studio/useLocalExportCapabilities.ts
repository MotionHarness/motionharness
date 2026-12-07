import { useEffect, useState } from 'react';
import type { StudioExportCapabilities } from './export-actions.js';
import type { StudioRequest } from './transport.js';

const initial: StudioExportCapabilities = { formats: ['mp4', 'png', 'png-sequence', 'apng', 'wav'], motionBlur: true };

export function useLocalExportCapabilities(request: StudioRequest | undefined): StudioExportCapabilities {
  const [capabilities, setCapabilities] = useState(initial);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    setCapabilities(initial);
    void request<StudioExportCapabilities>('exports/capabilities', undefined, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setCapabilities(value); })
      .catch(() => { });
    return () => controller.abort();
  }, [request]);
  return capabilities;
}
