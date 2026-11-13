import type { NativeExportFormat } from '@motionharness/sdk/host/render';
import { exportFormats } from './export-formats.js';
type FileFormat = NativeExportFormat|'vmg'|'json';
const fileSpec=(format:FileFormat)=>format==='json'?{ext:'json',mime:'application/json'}:format==='vmg'?{ext:'vmg',mime:'application/octet-stream'}:exportFormats[format];
/** A browser-owned destination. Handles stay in this page, never in project data. */
export interface ExportFileDestination {
  name: string;
  write(source: string | Blob, signal: AbortSignal): Promise<void>;
}
export interface ExportFileDelivery {
  name: string;
  status: 'pending' | 'saving' | 'saved' | 'failed';
  error?: string;
}
type SavePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;
const picker = () => typeof window === 'undefined' ? undefined : (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
export const supportsExportFilePicker = () => typeof picker() === 'function';

export const exportFileName = (name: string, format: FileFormat) =>
  `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || (format === 'vmg' ? 'project' : 'export')}.${fileSpec(format).ext}`;

/** Invoke directly from the click handler, before any network request consumes
 * the browser's transient user activation. AbortError can mean dismissal or a
 * browser refusal; null only tells callers that no destination was selected. */
export async function chooseExportFile(format: FileFormat, projectName: string): Promise<ExportFileDestination | null> {
  const select = picker();
  if (!select) throw new Error('当前浏览器不支持选择保存位置，请使用下载按钮。');
  let handle: FileSystemFileHandle;
  try {
    handle = await select.call(window, {
      suggestedName: exportFileName(projectName, format),
      types: [{ description: format==='png-sequence'?'PNG (ZIP)':format.toUpperCase(), accept: { [fileSpec(format).mime]: ['.'+fileSpec(format).ext] } }],
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
  return {
    name: handle.name,
    async write(source, signal) {
      const response = typeof source === 'string' ? await fetch(source, { signal }) : new Response(source);
      if (!response.ok) {
        let message = '读取导出文件失败，请重试。';
        try { const data = await response.json(); if (typeof data.error === 'string') message = data.error; } catch { /* Keep the fallback for non-JSON errors. */ }
        throw new Error(message);
      }
      if (!response.body) throw new Error('导出文件为空，请重新导出。');
      let writable: FileSystemWritableFileStream | undefined;
      let bytes = 0;
      try {
        signal.throwIfAborted();
        writable = await handle.createWritable();
        const checked = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) { bytes += chunk.byteLength; controller.enqueue(chunk); },
          flush() { if (!bytes) throw new Error('导出文件为空，请重新导出。'); },
        }));
        // pipeTo closes the file only after all bytes arrive and aborts partial
        // writes on failure. Large videos never need to be held in a JS Blob.
        await checked.pipeTo(writable, { signal });
      } catch (error) {
        await response.body.cancel().catch(() => {});
        await writable?.abort().catch(() => {});
        throw error;
      }
    },
  };
}
