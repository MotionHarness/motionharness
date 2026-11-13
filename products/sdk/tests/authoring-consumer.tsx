import { Canvas, Video, defineComponent, defineComposition, discoverComposition, field, Image, Instance, Layer, useFont, useTime, type AssetReference } from "@motionharness/sdk";

const Title = defineComponent({
  id: "title",
  parameters: { text: field.text({ label: "Text", default: "Hello" }), size: field.number({ label: "Size", default: 30 }) },
  component({ text, size }) {
    const upper: string = text.toUpperCase();
    const numeric: number = size;
    return <h1 style={{ fontSize: numeric, opacity: Math.min(1, useTime()) }}>{upper}</h1>;
  },
});
const Poster = defineComponent({
  id: "poster",
  parameters: { title: field.component({ label: "Title", component: Title, initialProps: { text: "Launch" } }) },
  component({ title }) { return <><Instance value={title} /><Title text="Decoration" size={10} /></>; },
});
const List = defineComponent({
  id: "list",
  parameters: { titles: field.componentList({ label: "Titles", component: Title, initialItems: [{ text: "One" }] }) },
  component({ titles }) { return <>{titles.map(title => <Instance key={title.$instance} value={title} />)}</>; },
});
void List;
const Positioned = defineComponent({ id: "positioned", parameters: { placement: field.transform({ label: "Placement", default: { x: 20 }, animatable: true }) },
  component({ placement }) { const x: number = placement.x; return <Layer value={placement}>{x}</Layer>; },
});
void Positioned;
const picture: AssetReference<'image'> = { $asset: "a".repeat(64), kind: "image", name: "picture.png" };
const font: AssetReference<'font'> = { $asset: "b".repeat(64), kind: "font", name: "brand.woff2" };
const Media = defineComponent({ id: "media", parameters: { image: field.asset({ label: "Image", default: picture, accept: "image" }), font: field.asset({ label: "Font", default: font, accept: "font" }) },
  component({ image, font }) { return <div style={{ fontFamily: useFont(font) }}><Image asset={image} alt="Picture" width={100} /></div>; },
});
void Media;
const clip: AssetReference<'video'> = { $asset: "c".repeat(64), kind: "video", name: "clip.mp4" };
const drawing = <><Video asset={clip} loop /><Canvas width={100} height={100} draw={({ context, time }) => { context.fillStyle = "red"; context.fillRect(time, 0, 10, 10); }} />
  <Canvas mode="webgl2" width={100} height={100} draw={({ context }) => { context.clear(context.COLOR_BUFFER_BIT); }} /></>;
void drawing;
discoverComposition(defineComposition({ id: "test", component: Poster, width: 1280, height: 720, fps: 30, duration: 3 }));
// @ts-expect-error ordinary JSX requires the component's actual props
const invalid = <Title text={123} size={10} />;
// @ts-expect-error instance initialization is checked against the child contract
field.component({ label: "Title", component: Title, initialProps: { size: "large" } });
void invalid;
const Choice = defineComponent({ id: 'choice', parameters: {
  direction: field.select({ label: 'Direction', default: 'left', options: [{ label: 'Left', value: 'left' }, { label: 'Right', value: 'right' }], presentation: 'buttons' }),
}, component({ direction }) { const checked: 'left' | 'right' = direction; return <span>{checked}</span>; } });
void Choice;
field.select({ label: 'Direction', options: [{ label: 'Left', value: 'left' }],
  // @ts-expect-error defaults must belong to the declared option values
  default: 'missing',
});

const Bounded = defineComponent({ id: 'bounded', parameters: { lower: field.number({ label: 'Lower', default: 0 }), upper: field.number({ label: 'Upper', default: 10 }) },
  // @ts-expect-error validate was removed; migrate by deleting this declaration
  validate: () => [], component({ lower, upper }) { return <span>{lower}–{upper}</span>; },
});
void Bounded;
import { cubicBezier, evaluateEasing } from '@motionharness/sdk';
const curve = cubicBezier(.25, -.2, .75, 1.2);
const eased: number = evaluateEasing(curve, .5);
field.number({label:'Curve',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:eased,easing:curve}]}});

import { NAMED_EASINGS, type NamedEasing } from '@motionharness/sdk';
for (const name of NAMED_EASINGS) { const typed: NamedEasing = name; evaluateEasing(typed, .25); }
field.number({label:'Named curve',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1,easing:'expo-in-out'}]}});
import { mapAnimationTime } from '@motionharness/sdk';
field.number({label:'Loop',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1}],loop:{start:0,end:1,mode:'ping-pong'}}});
const loopTime: number = mapAnimationTime(2.25, {start:0,end:1,mode:'repeat'});void loopTime;
import { spring, springState, inertia, noise, oscillate } from '@motionharness/sdk';
const physical: number = spring(.5,{stiffness:100,damping:20,mass:1}) + inertia(.5,{velocity:2}) + noise(.5,{seed:'title'}) + oscillate(.5,{frequency:2});
const speed: number = springState(.5).velocity;void physical;void speed;
import { sampleVelocity, dampedFollow } from '@motionharness/sdk';
const Tilt=defineComponent({id:'tilt',parameters:{x:field.number({label:'X',default:0,animatable:true}),tilt:field.number({label:'Tilt',default:0})},computed:{response:{parameter:'tilt',dependencies:['x'],evaluate:(_values,{time,sampleNumber})=>dampedFollow(time,t=>sampleVelocity(t,s=>sampleNumber('x',s)),{from:0,damping:20})}},component:({tilt})=><span>{tilt}</span>});void Tilt;
const DataChart=defineComponent({id:'chart',parameters:{rows:field.table({label:'Rows',identity:'name',columns:{name:field.text({label:'Name',default:''}),amount:field.number({label:'Amount',default:0})},initialRows:[{name:'A',amount:10}]})},component({rows}){
  const total:number=rows.reduce((sum,row)=>sum+row.values.amount,0);
  const amounts:number[]=rows.map(row=>row.values.amount);
  // @ts-expect-error table columns live inside values, not on the row wrapper
  rows[0].amount;
  void amounts;
  return <div>{total}</div>;
}});void DataChart;
import { resolveVideoTime } from '@motionharness/sdk';
const videoAsset={ $asset:'a'.repeat(64),kind:'video' as const,name:'clip.mp4' };
const controlledVideo=<Video asset={videoAsset} playbackRate={2} startFrom={.5} holdAt={1} loop/>;
const sourceTime:number=resolveVideoTime(.5,{playbackRate:2});void controlledVideo;void sourceTime;
import { defineFont } from '@motionharness/sdk';
const declaredFont=defineFont({family:'Brand',faces:[{asset:{$asset:'a'.repeat(64),kind:'font',name:'font.woff2'},weight:700,style:'italic'}],cssVariable:'--mh-font-brand'});
function DeclaredFontText(){const family:string=useFont(declaredFont);return <span style={{fontFamily:family}}>Font</span>;}void DeclaredFontText;

import { useNumberSampler, followNumber } from '@motionharness/sdk';
function FollowDemo(){const source=useNumberSampler('position');const x:number=followNumber(useTime(),source,{delay:.2,offset:10});return <span>{x}</span>;}void FollowDemo;
const Computed=defineComponent({id:'computed',parameters:{speed:field.number({label:'Speed',default:10}),x:field.number({label:'X',default:0,animatable:true})},computed:{motion:{parameter:'x',evaluate:({speed},{time})=>speed*time}},component({x}){return <div>{x}</div>;}});void Computed;
import { pointAtFraction, pathData, TrimPath } from '@motionharness/sdk';
const endpoint=pointAtFraction({x:0,y:0,width:100,height:40},{x:1,y:.5});
const trimmed=<svg><TrimPath d={pathData([{x:0,y:0},endpoint])} trim={{end:.5}} stroke="white"/></svg>;void trimmed;
import { usePath, followPath, createPathSampler } from '@motionharness/sdk';
function AlongPath(){const path=usePath('M0 0 C0 100 100 100 100 0');const p=followPath(path,.5,{orientToPath:true,rotationOffset:10});return <g transform={`translate(${p.x} ${p.y}) rotate(${p.rotation})`}/>;}void AlongPath;void createPathSampler;
import { EffectStack, createEffect } from '@motionharness/sdk';
const EffectsDemo=defineComponent({id:'effects',parameters:{fx:field.effects({label:'Effects',initial:[{type:'blur',params:{radius:4}}]})},component({fx}){return <EffectStack width={100} height={100} effects={fx}><div/></EffectStack>;}});void EffectsDemo;void createEffect;
import { Mask } from '@motionharness/sdk';
const masked=<Mask width={100} height={100} mode="luminance" opacity={.5} inverted mask={<circle cx={50} cy={50} r={30} fill="white"/>}><div>Masked</div></Mask>;void masked;
const CustomEditor=defineComponent({id:'custom-editor',parameters:{gap:field.number({label:'Gap',default:10})},actions:{spread:{label:'Spread',run:({gap},{projectTime})=>[{type:'edit',parameter:'gap',value:gap+10,time:projectTime}]}},controls:{spacing:{label:'Spacing',parameters:['gap'],placement:'toolbar',component:({values,commit})=><button onClick={()=>void commit([{type:'edit',parameter:'gap',value:values.gap+1}])}>{values.gap}</button>}},component:({gap})=><div>{gap}</div>});void CustomEditor;
import { geometryStyle, geometryValue } from '@motionharness/sdk';
const GeometryBox=defineComponent({id:'geometry-box',parameters:{box:field.geometry({label:'Box',default:geometryValue({width:80,height:40}),animatable:true})},component:({box})=><div style={geometryStyle(box,{width:800,height:450})}><div/></div>});void GeometryBox;
const textureInput=document.createElement('div');
const textured=<Canvas width={100} height={100} draw={async({context,texture})=>{const input=await texture(textureInput,{region:{x:0,y:0,width:100,height:100}});const version:number=input.version;context.drawImage(input.source,0,0,input.width,input.height);void version;}}/>;void textured;
import { GpuCanvas, type GpuGraphPass } from '@motionharness/sdk';
const pass:GpuGraphPass={id:'copy',fragmentShader:`#version 300 es
precision highp float;in vec2 vUV;uniform sampler2D source;out vec4 color;
void main(){color=texture(source,vUV);}`,textures:{source:{input:'source'}}};
const managedGpu=<GpuCanvas width={100} height={100} inputs={{source:{current:textureInput}}} graph={{passes:[pass],output:{pass:'copy'}}}/>;void managedGpu;
// Invalid contracts should be rejected before a project is launched.
// @ts-expect-error numeric bounds do not belong to text fields
field.text({label:'Text',default:'x',min:0});
// @ts-expect-error effect-specific parameter names are checked
createEffect({type:'blur',params:{brightness:1}},'invalid');
const invalidCommand:import('@motionharness/sdk').ComponentCommand = {
  // @ts-expect-error project settings are outside a component's scope
  type:'settings',
};
void invalidCommand;
const boundRef = {current:null as HTMLDivElement|null};
const ordinaryProps = <Layer ref={boundRef} value={{x:1}} style={{color:'red'}} aria-label="Layer" data-example="yes"/>;
void ordinaryProps;
const motionLayer = <Layer value={{x:20,rotation:10}} bindings="parameters" offset={{x:2,rotation:3}} />;
// @ts-expect-error offsets use parent pixels and degrees, not grouped percentage geometry
const percentageOffset = <Layer value={geometryValue({unit:'composition-percent'})} binding="placement" offset={{rotation:3}} />;
void [motionLayer,percentageOffset];
const geometryLayer=<Layer value={geometryValue({unit:'composition-percent'})} binding="placement" />;
// @ts-expect-error grouped geometry cannot use numeric-parameter bindings
const invalidGeometryBinding=<Layer value={geometryValue()} bindings="parameters" />;
void [geometryLayer,invalidGeometryBinding];
const rawPixels:import('@motionharness/sdk').TextureOptions={source:'bitmap'};
const styledPixels:import('@motionharness/sdk').TextureOptions={source:'dom',region:{x:0,y:0,width:20,height:10}};
// @ts-expect-error raw pixels have no CSS crop/resize/exclusion semantics
const invalidPixels:import('@motionharness/sdk').TextureOptions={source:'bitmap',width:20};
void [rawPixels,styledPixels,invalidPixels];

// Effect declarations and persisted instances retain the same discriminant.
const typedBlur = createEffect({type:'blur',params:{radius:4}},'blur');
const radius:number = typedBlur.params.radius;
// @ts-expect-error a blur does not acquire another effect's parameters after creation
typedBlur.params.mode = 'screen';
// @ts-expect-error blend-mode has enabled, not an intensity control
createEffect({type:'blend-mode',intensity:1},'blend');
const blend = createEffect({type:'blend-mode',params:{mode:'screen'}},'blend');
// @ts-expect-error persisted blend-mode has no intensity either
blend.intensity = .5;
// @ts-expect-error blend-mode cannot animate a nonexistent intensity
blend.tracks = {intensity:{keyframes:[{id:'a',time:0,value:0,easing:'linear'}]}};
// @ts-expect-error boolean tracks cannot carry interpolated numeric values
typedBlur.tracks = {enabled:{keyframes:[{id:'a',time:0,value:.5,easing:'linear'}]}};
// @ts-expect-error radius tracks are numeric
typedBlur.tracks = {radius:{keyframes:[{id:'a',time:0,value:'4',easing:'linear'}]}};
// @ts-expect-error select track values must be one of the declared blend modes
blend.tracks = {mode:{keyframes:[{id:'a',time:0,value:'invalid',easing:'linear'}]}};
const textureEffect = createEffect({type:'texture-overlay'},'texture');
// @ts-expect-error managed assets are not keyframeable
textureEffect.tracks = {asset:{keyframes:[{id:'a',time:0,value:null,easing:'linear'}]}};
void radius;

// @ts-expect-error texture effects accept managed images, not videos
createEffect({type:'texture-overlay',params:{asset:videoAsset}},'invalid-video-texture');
// @ts-expect-error frame effects accept managed images, not fonts
createEffect({type:'frame',params:{asset:{$asset:'a'.repeat(64),kind:'font',name:'font.woff2'}}},'invalid-font-frame');

const ImageEffectAuthor=defineComponent({id:'image-effect-author',parameters:{image:field.asset({label:'Image',accept:'image',default:{$asset:'a'.repeat(64),kind:'image',name:'image.png'}})},component({image}){const fx=createEffect({type:'texture-overlay',params:{asset:image}},'image');return <EffectStack effects={[fx]} width={40} height={20}/>;}});
// @ts-expect-error a single-kind image field cannot default to video
field.asset({label:'Image',accept:'image',default:videoAsset});
// @ts-expect-error a mixed image/video field still cannot default to font
field.asset({label:'Media',accept:['image','video'],default:{$asset:'a'.repeat(64),kind:'font',name:'font.woff2'}});
void ImageEffectAuthor;

const MixedEffectAuthor=defineComponent({id:'mixed-effect-author',parameters:{media:field.asset({label:'Media',accept:['image','video'],default:picture})},component({media}){if(media.kind==='image'){const fx=createEffect({type:'texture-overlay',params:{asset:media}},'image');return <EffectStack effects={[fx]} width={40} height={20}/>;}return <Video asset={media}/>;}});
void MixedEffectAuthor;

const moveKey:import('@motionharness/sdk').TimeRemapRetimeAction={operation:'move',keyframeId:'point',time:1};
const moveBoundary:import('@motionharness/sdk').TimeRemapRetimeAction={operation:'move',boundary:'start',time:1};
// @ts-expect-error a move requires exactly one target
const missingMoveTarget:import('@motionharness/sdk').TimeRemapRetimeAction={operation:'move',time:1};
// @ts-expect-error a key and boundary are mutually exclusive
const ambiguousMoveTarget:import('@motionharness/sdk').TimeRemapRetimeAction={operation:'move',keyframeId:'point',boundary:'end',time:1};

// Multi-key commands stay explicit; persistent keyframe grouping is not public API.
import type {ComponentCommand, CopiedKeyframe, EffectInstance} from '@motionharness/sdk';
const selectedKeys=[{instanceId:'node',parameter:'x',keyframeId:'key'}];
const multiMove:ComponentCommand={type:'keyframes/selection',operation:'move',keys:selectedKeys,delta:1};void multiMove;
// @ts-expect-error Keyframe grouping commands were removed.
const groupedMove:ComponentCommand={type:'keyframes/selection',operation:'group',keys:selectedKeys};void groupedMove;
// @ts-expect-error A selection must identify keys explicitly.
const groupTarget:ComponentCommand={type:'keyframes/selection',operation:'move',groupIds:['pose'],delta:1};void groupTarget;
// @ts-expect-error Copied keys carry no persistent association.
const groupedSnapshot:CopiedKeyframe={instanceId:'node',parameter:'x',offset:0,value:1,easing:'linear',groupId:'pose'};void groupedSnapshot;
// @ts-expect-error Effect keys carry no persistent association.
const groupedEffect:NonNullable<NonNullable<EffectInstance<'blur'>['tracks']>['radius']>={keyframes:[{id:'key',time:0,value:1,easing:'linear',groupId:'pose'}]};void groupedEffect;
// @ts-expect-error A batch edit requires explicit key references.
const missingKeyTargets:ComponentCommand={type:'keyframes/selection',operation:'move',delta:1};void missingKeyTargets;
