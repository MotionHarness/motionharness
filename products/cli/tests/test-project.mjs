import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function writeTestProject(directory) {
  await mkdir(join(directory, 'src'), { recursive: true });
  await writeFile(join(directory, 'mh.json'), JSON.stringify({ version: 3, projectType: 'pro', runtimeVersion: 1, entry: 'src/project.tsx' }));
  await writeFile(join(directory, 'src/project.tsx'), `import { defineComponent, defineComposition, field, Instance } from '@motionharness/sdk';
import { TestLabel } from './TestLabel';
const Root = defineComponent({
  id: 'test-root',
  parameters: { main: field.component({ label: 'Label', component: TestLabel }) },
  component({ main }) { return <div style={{ width: '100%', height: '100%', background: '#151515' }}><Instance value={main} /></div>; },
});
export default defineComposition({ id: 'test-project', component: Root, width: 320, height: 180, duration: 4, fps: 30 });
`);
  await writeFile(join(directory, 'src/TestLabel.tsx'), `import { defineComponent, field } from '@motionharness/sdk';
import './test-scene.css';
export const TestLabel = defineComponent({
  id: 'test-label',
  parameters: {
    text: field.text({ label: 'Text', default: 'Test label' }),
  },
  component({ text }) { return <span className="test-label">{text}</span>; },
});
`);
  await writeFile(join(directory, 'src/test-scene.css'), '.test-label { color: white; padding: 1px; }\n');
}
