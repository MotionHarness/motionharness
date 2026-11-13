use serde_json::json;

pub fn standard_files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("mh.json", r##"{
  "version": 3,
  "projectType": "standard",
  "runtimeVersion": 1,
  "entry": "src/scene.js",
  "width": 1280,
  "height": 720,
  "duration": 4,
  "fps": 30
}
"##.as_bytes().to_vec()),
        ("src/scene.js", r##"export default function ({ root }) {
  root.style.cssText += ';background:#141414;color:#fff;display:grid;place-items:center;font:80px system-ui';
  const title = document.createElement('div');
  title.textContent = 'MotionHarness';
  root.append(title);
  return {
    prepareFrame(time) {
      const progress = Math.min(1, time / 0.8);
      title.style.opacity = String(progress);
      title.style.transform = `translateY(${40 * (1 - progress) ** 3}px)`;
    },
    dispose() { title.remove(); },
  };
}
"##.as_bytes().to_vec()),
    ]
}

pub fn pro_files(sdk: &str) -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("package.json", serde_json::to_vec_pretty(&json!({
            "name": "mh-composition", "private": true, "type": "module",
            "dependencies": {"@motionharness/sdk": sdk, "react": "19.2.8", "react-dom": "19.2.8"},
            "devDependencies": {"@types/react": "19.2.14", "typescript": "5.9.3"},
        })).unwrap()),
        ("mh.json", r##"{
  "version": 3,
  "projectType": "pro",
  "runtimeVersion": 1,
  "entry": "src/project.ts"
}
"##.as_bytes().to_vec()),
        ("tsconfig.json", r##"{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": [
    "src"
  ]
}
"##.as_bytes().to_vec()),
        ("src/assets.d.ts", r##"declare module '*.png' { const asset: import('@motionharness/sdk').AssetReference<'image'>; export default asset; }
declare module '*.jpg' { const asset: import('@motionharness/sdk').AssetReference<'image'>; export default asset; }
declare module '*.jpeg' { const asset: import('@motionharness/sdk').AssetReference<'image'>; export default asset; }
declare module '*.webp' { const asset: import('@motionharness/sdk').AssetReference<'image'>; export default asset; }
declare module '*.svg' { const asset: import('@motionharness/sdk').AssetReference<'image'>; export default asset; }
declare module '*.gif' { const asset: import('@motionharness/sdk').AssetReference<'image'>; export default asset; }
declare module '*.avif' { const asset: import('@motionharness/sdk').AssetReference<'image'>; export default asset; }
declare module '*.woff' { const asset: import('@motionharness/sdk').AssetReference<'font'>; export default asset; }
declare module '*.woff2' { const asset: import('@motionharness/sdk').AssetReference<'font'>; export default asset; }
declare module '*.ttf' { const asset: import('@motionharness/sdk').AssetReference<'font'>; export default asset; }
declare module '*.otf' { const asset: import('@motionharness/sdk').AssetReference<'font'>; export default asset; }
declare module '*.mp4' { const asset: import('@motionharness/sdk').AssetReference<'video'>; export default asset; }
declare module '*.webm' { const asset: import('@motionharness/sdk').AssetReference<'video'>; export default asset; }
declare module '*.wav' { const asset: import('@motionharness/sdk').AssetReference<'audio'>; export default asset; }
declare module '*.mp3' { const asset: import('@motionharness/sdk').AssetReference<'audio'>; export default asset; }
declare module '*.m4a' { const asset: import('@motionharness/sdk').AssetReference<'audio'>; export default asset; }
declare module '*.m4b' { const asset: import('@motionharness/sdk').AssetReference<'audio'>; export default asset; }
declare module '*.aac' { const asset: import('@motionharness/sdk').AssetReference<'audio'>; export default asset; }
"##.as_bytes().to_vec()),
        ("src/Title.tsx", r##"import { defineComponent, field, Layer, basicTransformParameters, basicTransformValue } from '@motionharness/sdk';
import './title.css';

export const Title = defineComponent({
  id: 'title',
  parameters: {
    text: field.text({ label: '文字', default: '标题' }),
    color: field.color({ label: '颜色', default: '#60a5fa' }),
    fontSize: field.number({ label: '字号', default: 48, min: 12, max: 240, animatable: true }),
    ...basicTransformParameters({ animations: {
      y: { keyframes: [{ time: 0, value: 30, easing: 'ease-out' }, { time: .6, value: 0 }] },
      opacity: { keyframes: [{ time: 0, value: 0, easing: 'ease-out' }, { time: .6, value: 1 }] },
    } }),
  },
  component(values) {
    const { text, color, fontSize } = values;
    return <Layer bindings="parameters" value={basicTransformValue(values)}><h2 className="motion-title" style={{ margin: 0, color, fontSize }}>{text}</h2></Layer>;
  },
});
"##.as_bytes().to_vec()),
        ("src/Poster.tsx", r##"import { defineComponent, field, Instance, Layer, basicTransformParameters, basicTransformValue, Graphic, basicGraphicPresets, defineContainerComponent } from '@motionharness/sdk';
import { Title } from './Title';

const GraphicGroup = defineContainerComponent({ id: 'graphic-group', component: Graphic, presets: basicGraphicPresets });

export const Poster = defineComponent({
  id: 'poster',
  parameters: {
    ...basicTransformParameters(),
    background: field.color({ label: '画布背景', labelTranslations: { en: 'Canvas background' }, default: '#111827', animatable: true }),
    graphics: field.componentList({ label: '基础图形', component: Graphic, presets: basicGraphicPresets }),
    groups: field.componentList({ label: '容器', component: GraphicGroup }),
    main: field.component({ label: '主标题', component: Title, initialProps: { text: '新品发布', fontSize: 64 } }),
    subtitle: field.component({ label: '副标题', component: Title, editableTiming: true, initialProps: { text: '让创意动起来', fontSize: 32 } }),
  },
  component(values) {
    const {main,subtitle,graphics,groups,background}=values;
    return <Layer bindings="parameters" value={basicTransformValue(values)} style={{ position: 'relative', width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: 24, background }}>
      <Instance value={main} /><Instance value={subtitle} />
      {graphics.map(item => <Instance key={item.$instance} value={item} />)}
      {groups.map(item => <Instance key={item.$instance} value={item} />)}
    </Layer>;
  },
});
"##.as_bytes().to_vec()),
        ("src/title.css", r##".motion-title { font-family: sans-serif; letter-spacing: 1px; }
"##.as_bytes().to_vec()),
        ("src/project.ts", r##"import { defineComposition } from '@motionharness/sdk';
import { Poster } from './Poster';
export default defineComposition({ id: 'poster', component: Poster, width: 800, height: 450, fps: 30, duration: 3 });
"##.as_bytes().to_vec()),
    ]
}
