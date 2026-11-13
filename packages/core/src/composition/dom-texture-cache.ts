/** Scene-owned, byte-bounded cache. Keys describe immutable data, never DOM identity.
 * Returned canvases are copies: frame cleanup must not clear cached pixels. */
export function createDomTextureCache(maxBytes = 64 * 1024 * 1024) {
  type Entry = { bytes: number; value: string | HTMLCanvasElement };
  const entries = new Map<string, Entry>();
  let bytes = 0;
  const remove = (key: string) => {
    const entry = entries.get(key); if (!entry) return;
    entries.delete(key); bytes -= entry.bytes;
    if (typeof entry.value !== 'string') entry.value.width = entry.value.height = 0;
  };
  const get = (key: string) => {
    const entry = entries.get(key);
    if (entry) { entries.delete(key); entries.set(key, entry); }
    return entry?.value;
  };
  const put = (key: string, value: Entry['value'], size: number) => {
    remove(key);
    entries.set(key, { value, bytes: size }); bytes += size;
    while (bytes > maxBytes) remove(entries.keys().next().value!);
  };
  return {
    // Blob URLs identify immutable bytes. Mutable HTTP URLs must be fetched again.
    resource(url: string): string | undefined {
      if (!url.startsWith('blob:')) return;
      const value = get('resource:' + url); return typeof value === 'string' ? value : undefined;
    },
    storeResource(url: string, value: string) {
      if (url.startsWith('blob:')) put('resource:' + url, value, (url.length + value.length) * 2);
    },
    raster(svg: string, output: HTMLCanvasElement): boolean {
      const value = get('raster:' + svg);
      if (!value || typeof value === 'string') return false;
      const draw = output.getContext('2d'); if (!draw) throw new Error('Texture canvas unavailable');
      draw.drawImage(value, 0, 0); return true;
    },
    storeRaster(svg: string, source: HTMLCanvasElement) {
      const size = svg.length * 2 + source.width * source.height * 4;
      if (size > maxBytes) return;
      const copy = document.createElement('canvas'); copy.width = source.width; copy.height = source.height;
      const draw = copy.getContext('2d'); if (!draw) throw new Error('Texture cache canvas unavailable');
      draw.drawImage(source, 0, 0); put('raster:' + svg, copy, size);
    },
    dispose() { for (const key of entries.keys()) remove(key); },
  };
}
export type DomTextureCache = ReturnType<typeof createDomTextureCache>;
