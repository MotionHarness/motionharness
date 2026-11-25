import { fileURLToPath } from 'node:url';
import { build, type Rolldown } from 'vite';
import { expect, it } from 'vitest';

it('keeps optional implementations out of both editor startup graphs and keeps the viewer independent', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const entries = {
    pro: 'export { Studio } from "@motionharness/studio";',
    standard: 'export { mountStandardWorkStudio } from "@motionharness/studio/standard";',
    view: 'export { StudioViewer, createDirectStandardPlaybackRuntime } from "@motionharness/studio/view";',
    'view-pro': 'export { createDirectPlaybackRuntime } from "@motionharness/studio/view/pro";',
  };
  const result = await build({
    configFile: false, root, logLevel: 'error', worker: { format: 'es' },
    plugins: [{
      name: 'studio-entry-fixture',
      resolveId(id) { if (Object.hasOwn(entries, id)) return `${root}/${id}.entry.js`; },
      load(id) {
        return Object.entries(entries).find(([name]) => id === `${root}/${name}.entry.js`)?.[1];
      },
    }],
    build: {
      target: 'es2022', write: false, minify: false,
      rolldownOptions: { input: Object.keys(entries), preserveEntrySignatures: 'strict' },
    },
  }) as Rolldown.RolldownOutput;
  const chunks = result.output.filter(chunk => chunk.type === 'chunk');
  const optional = /\/(?:AgentHookControls|AgentHookManager|AgentInput|agent-sync|CanvasMarkers|ProWorkflow|TimeMarkerEditor|TimeMarkerLane|NotesPanel|marker-attachments|AssetCenter|AssetPicker|CheckpointControls|ExportPanel|StandardExportPanel|export-task|ProjectLaunchDialog|ProjectSavePanel)\.js$/;
  const editing = /\/(?:CompositionStudio|project-session|browser-project-session|WorkspaceShell|CompositionTimeline|component-editor|snapshot)\.js$/;
  const kernel = /\/edit-kernel\.js$/;
  function modulesFor(entry: keyof typeof entries, followDynamic = false) {
    const included = new Set<string>(), visited = new Set<string>();
    const visit = (chunk: (typeof chunks)[number]) => {
      if (visited.has(chunk.fileName)) return;
      visited.add(chunk.fileName);
      for (const id of chunk.moduleIds) included.add(id.replaceAll('\\', '/'));
      const imports = followDynamic ? [...chunk.imports, ...chunk.dynamicImports] : chunk.imports;
      for (const file of imports) {
        const dependency = chunks.find(item => item.fileName === file);
        if (dependency) visit(dependency);
      }
    };
    const chunk = chunks.find(item => item.isEntry && item.facadeModuleId === `${root}/${entry}.entry.js`);
    expect(chunk, entry).toBeDefined();
    visit(chunk!);
    return [...included];
  }
  for (const entry of ['pro', 'standard'] as const) {
    expect(modulesFor(entry).filter(id => optional.test(id)), entry).toEqual([]);
    expect(modulesFor(entry, true).some(id => optional.test(id)), `${entry} still has optional features`).toBe(true);
  }
  expect(modulesFor('view').filter(id => /\/ProScene\.js$/.test(id))).toEqual([]);
  expect(modulesFor('view', true).filter(id => optional.test(id) || editing.test(id) || kernel.test(id))).toEqual([]);
  // Pro still uses the shared Core validator and time mapping. Its adapter does
  // not import mutation UI, thumbnail capture or an editing session.
  expect(modulesFor('view-pro', true).filter(id => optional.test(id) || editing.test(id))).toEqual([]);
}, 30000);
