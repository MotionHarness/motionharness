import { createRoot } from 'react-dom/client';
import { createRef, useState } from 'react';
import { Studio, createHttpProjectSession, type StudioHandle } from '@motionharness/studio';

declare const __HTTP_STUDIO_CONFIG__: { id: string; apiUrl: string; buildBaseUrl: string };
const project = createHttpProjectSession({ ...__HTTP_STUDIO_CONFIG__, pollInterval: 40 });
const first = createRef<StudioHandle>(), second = createRef<StudioHandle>();
const created: string[] = [];
const allocate = project.createClientId.bind(project);
project.createClientId = () => { const id = allocate(); created.push(id); return id; };
let showFirst!: (visible: boolean) => void;
function Workbench() {
  const [visible, setVisible] = useState(true);
  showFirst = setVisible;
  return <div style={{ display: 'flex', gap: 12 }}>
    <section data-http-view="first" style={{ width: 950, height: 740 }}>{visible && <Studio ref={first} project={project} locale="en" />}</section>
    <section data-http-view="second" style={{ width: 950, height: 740 }}><Studio ref={second} project={project} locale="en" /></section>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Workbench />);
Object.assign(window, { httpStudioProof: {
  read: () => ({ first: first.current?.getContext(), second: second.current?.getContext(), created, connection: project.getSnapshot().connection }),
  firstVisible: (visible: boolean) => showFirst(visible),
} });
