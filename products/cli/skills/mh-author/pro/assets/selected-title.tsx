import {
  Canvas, Instance, Layer, defineComponent, defineComposition, field, useInstance, useTime,
  basicTransformParameters, basicTransformValue, basicTransformMatrix,
} from '@motionharness/sdk';

// Use as a Pro entry. Canvas draws the background and title. The title's Layer
// supplies only its edit box; the icon beside it has its own SVG and edit box.
const titleWidth = 320, titleHeight = 48;
const Title = defineComponent({
  id: 'selected-title',
  parameters: {
    text: field.text({label: '文字', default: 'MotionHarness'}),
    color: field.color({label: '颜色', default: '#f4f6f8', animatable: true}),
    ...basicTransformParameters({
      defaults: {x: 64, y: 140, anchorX: titleWidth / 2, anchorY: titleHeight / 2},
      animations: {opacity: {keyframes: [{time: 0, value: 0}, {time: 0.4, value: 1}]}},
    }),
  },
  component(values) {
    return <Layer bindings="parameters" value={basicTransformValue(values)}
      style={{position: 'absolute', left: 0, top: 0, width: titleWidth, height: titleHeight}} />;
  },
});

const Icon = defineComponent({
  id: 'selected-icon',
  parameters: basicTransformParameters({defaults: {x: 404, y: 148, anchorX: 16, anchorY: 16}}),
  component(values) {
    return <Layer bindings="parameters" value={basicTransformValue(values)}
      style={{position: 'absolute', left: 0, top: 0, width: 32, height: 32}}>
      <svg width={32} height={32} viewBox="0 0 32 32" style={{display: 'block'}}>
        <rect width={32} height={32} rx={8} fill="#e68a45" />
        <path d="M14 8l12 8-12 8z" fill="#14212b" />
      </svg>
    </Layer>;
  },
});

function drawBackground(context: CanvasRenderingContext2D, time: number) {
  context.fillStyle = '#14212b';
  context.fillRect(0, 0, 640, 360);
  context.fillStyle = '#e68a45';
  context.beginPath();
  context.arc(96 + 48 * Math.sin(time * 2), 64, 16, 0, Math.PI * 2);
  context.fill();
}

const Scene = defineComponent({
  id: 'selected-editing',
  parameters: {
    title: field.component({label: '标题', component: Title}),
    icon: field.component({label: '图标', component: Icon}),
  },
  component({title, icon}) {
    const time = useTime(), selected = useInstance(title);
    return <div style={{position: 'relative', width: 640, height: 360}}>
      <Canvas renderOnly width={640} height={360} style={{position: 'absolute', inset: 0}} draw={({context}) => {
        drawBackground(context, time); // Background keeps project time when Title is retimed.
        if (!selected.visible) return;
        const values = selected.values;
        context.save();
        // Match Layer: apply the linear transform around the same local pixel pivot.
        context.translate(values.x + values.anchorX, values.y + values.anchorY);
        const matrix = basicTransformMatrix(values);
        context.transform(matrix.a, matrix.b, matrix.c, matrix.d, 0, 0);
        context.translate(-values.anchorX, -values.anchorY);
        context.globalAlpha = values.opacity;
        context.fillStyle = values.color;
        context.font = 'bold 40px sans-serif';
        context.textBaseline = 'middle';
        context.fillText(values.text, 0, titleHeight / 2, titleWidth);
        context.restore();
      }}/>
      <Instance value={title} />
      <Instance value={icon} />
    </div>;
  },
});

export default defineComposition({id: 'selected-editing', component: Scene,
  width: 640, height: 360, duration: 3, fps: 30});
