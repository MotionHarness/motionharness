import { Canvas, Image, Video, defineComponent, defineComposition, field, useFont, useTime } from '@motionharness/sdk';
import video from './assets/video.mp4';
import picture from './assets/picture.png';
import font from './assets/brand.woff2';

const programs = new WeakMap<WebGL2RenderingContext, WebGLProgram>();
const delay = (signal: AbortSignal, milliseconds: number) => new Promise<void>((resolve, reject) => {
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, milliseconds);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
});
const Demo = defineComponent({
  id: 'frame-demo', parameters: { clip: field.asset({ label: 'Video', default: video, accept: 'video' }) },
  component({ clip }) {
    const time = useTime();
    const fontFamily = useFont(font);
    return <div style={{ width: '100%', height: '100%', position: 'relative', background: '#172033', color: 'white', padding: 20, boxSizing: 'border-box' }}>
      <h1 data-testid="frame-time" style={{ fontFamily, fontWeight: 400 }}>Frame {time.toFixed(3)} s</h1>
      <div style={{ display: 'flex', gap: 12 }}>
        <Video asset={clip} loop style={{ width: 240, height: 180, objectFit: 'contain' }} />
        <Canvas width={240} height={180} draw={async ({ context, time, signal }) => {
          await delay(signal, 35);
          context.fillStyle = `rgb(${Math.round(time / 3 * 255)}, 0, 0)`;
          context.fillRect(0, 0, 240, 180);
        }} />
        <Canvas mode="webgl2" width={240} height={180} draw={async ({ context: gl, time, signal, pixelWidth, pixelHeight }) => {
          await delay(signal, 20);
          let program = programs.get(gl);
          if (!program) {
            const shader = (type: number, source: string) => {
              const value = gl.createShader(type)!; gl.shaderSource(value, source); gl.compileShader(value);
              if (!gl.getShaderParameter(value, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(value) ?? 'Shader failed'); return value;
            };
            const vertex = shader(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.0-1.0,0,1); }');
            const fragment = shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float; uniform float t; uniform vec2 resolution; out vec4 color; void main(){ color=vec4(t/3.0,gl_FragCoord.y/resolution.y,1.0-t/3.0,1); }');
            program = gl.createProgram()!; gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
            gl.deleteShader(vertex); gl.deleteShader(fragment);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Program failed'); programs.set(gl, program);
          }
          gl.useProgram(program); gl.uniform1f(gl.getUniformLocation(program, 't'), time); gl.uniform2f(gl.getUniformLocation(program, 'resolution'), pixelWidth, pixelHeight); gl.drawArrays(gl.TRIANGLES, 0, 3);
        }} />
      </div>
      <Image asset={picture} alt="Original picture" style={{ position: 'absolute', right: 20, bottom: 20, width: 120 }} />
    </div>;
  },
});
export default defineComposition({ id: 'frame-ready', component: Demo, width: 800, height: 450, duration: 3, fps: 30 });
