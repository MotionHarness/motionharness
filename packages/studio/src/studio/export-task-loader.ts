import type { createExportTask } from './export-task.js';
import type { StudioVersion } from './transport.js';

/** The editor can expose actions without loading the export implementation. */
export function deferExportTask<S extends StudioVersion>(options: Parameters<typeof createExportTask<S>>[0]): ReturnType<typeof createExportTask<S>> {
  const load = async () => (await import('./export-task.js')).createExportTask(options);
  return {
    plan: async (...args) => (await load()).plan(...args),
    start: async (...args) => (await load()).start(...args),
    status: async (...args) => (await load()).status(...args),
    preview: async (...args) => (await load()).preview(...args),
    cancel: async (...args) => (await load()).cancel(...args),
  };
}
