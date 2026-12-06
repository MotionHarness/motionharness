import type { ComponentType } from "react";

export type ParameterKind = "geometry" | "effects" | "table" | "text" | "color" | "number" | "boolean" | "select" | "component" | "component-list" | "transform" | "asset";
export interface ParameterOption { readonly label: string; readonly labelTranslations?: Readonly<Record<string, string>>; readonly value: string }
export interface TransformValue { x: number; y: number; scaleX: number; scaleY: number; rotation: number }
export type AssetKind = "image" | "font" | "video" | "audio";
export type AssetAccept = AssetKind | readonly AssetKind[];
export type AssetReference<K extends AssetKind = AssetKind> = { [T in K]: { readonly $asset: string; readonly kind: T; readonly name: string } }[K];
export interface FrameContext { time: number; signal: AbortSignal }
/** DOM capture preserves CSS. Bitmap capture follows drawImage/texImage2D:
 * intrinsic image/video/canvas pixels, independent of CSS layout or transforms. */
export type TextureOptions =
  | { source?: "dom"; width?:number; height?:number; region?:{x:number;y:number;width:number;height:number}; pixelRatio?:number; exclude?:readonly Element[] }
  | { source: "bitmap"; width?:never; height?:never; region?:never; pixelRatio?:never; exclude?:never };

export interface TextureFrame { readonly version:number; readonly source:HTMLCanvasElement;readonly width:number;readonly height:number;readonly pixelWidth:number;readonly pixelHeight:number;readonly pixelRatio:number;readonly time:number;readonly colorSpace:"srgb";readonly origin:{x:number;y:number} }
export interface FrameTexture extends TextureFrame { readonly lifetime:'frame'; snapshot():Promise<ImageBitmap> }
export interface CanvasFrameContext<C> extends FrameContext { readonly output:HTMLCanvasElement; texture(element:Element|null,options?:TextureOptions):Promise<FrameTexture>; context: C; width: number; height: number; pixelWidth: number; pixelHeight: number; pixelRatio: number }
export type CanvasDraw = ((frame: CanvasFrameContext<CanvasRenderingContext2D>) => void | Promise<void>) | ((frame: CanvasFrameContext<WebGL2RenderingContext>) => void | Promise<void>);
/** References distinguish original inputs from intermediate GPU outputs. */
export type GpuTextureReference = { readonly input: string } | { readonly pass: string };
export interface GpuShaderPass {
  /** Complete GLSL ES 3.00 source, including #version, declarations and main(). */
  readonly fragmentShader: string;
  /** Optional full vertex shader for a three-vertex fullscreen draw using gl_VertexID. */
  readonly vertexShader?: string;
  readonly uniforms?: Readonly<Record<string, number | boolean | readonly number[] | Float32Array | Int32Array | Uint32Array>>;
  /** GLSL texture/output alpha convention. Defaults to straight; host converts at boundaries. */
  readonly alphaMode?: 'straight' | 'premultiplied';
}
export interface GpuGraphPass extends GpuShaderPass {
  readonly id: string;
  /** Explicit sampler2D uniform bindings. Full shaders use texture(name, uv). */
  readonly textures?: Readonly<Record<string, GpuTextureReference>>;
  /** Logical output dimensions; omitted dimensions use the enclosing canvas size. */
  readonly size?: { readonly width: number; readonly height: number };
}
export interface GpuGraph { readonly passes: readonly GpuGraphPass[]; readonly output: GpuTextureReference }
export interface GpuGraphTexture { readonly current: Element | null }
export interface GpuGraphSource { readonly element: Element | null; readonly options?: TextureOptions }
export type TableCell = string | number | boolean;
export interface TableRow<T extends Record<string, TableCell> = Record<string, TableCell>> { id: string; values: T }
export type EditableValue = null | import("./geometry.js").GeometryValue | import("./effects.js").EffectInstance[] | TableRow[] | string | number | boolean | TransformValue | AssetReference;
declare const instanceParameters: unique symbol;
export interface InstanceReference<S extends ParameterMap = ParameterMap> { readonly $instance: string; readonly [instanceParameters]?:S }
export interface InstanceSnapshot<S extends ParameterMap = ParameterMap> {readonly values:Readonly<InferParameters<S>>;readonly time:number;readonly visible:boolean}
export interface CubicBezierEasing { readonly type: "cubic-bezier"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }
export type NamedEasing = (typeof import("./easing.js").NAMED_EASINGS)[number];
export type ParameterEasing = NamedEasing | CubicBezierEasing;
export interface AnimationLoop { readonly start: number; readonly end: number; readonly mode: "repeat" | "ping-pong" }
export interface DefaultKeyframe<T> { time: number; value: T; easing?: ParameterEasing }
export interface InstanceTiming { start: number; duration?: number; /** Input seconds before timeRemap at the window start. Omitted means zero. */ offset?: number }
export interface Parameter<T> {
  readonly basicProperty?: import("./basic-properties.js").BasicProperty;
  readonly visibleWhen?: Readonly<Record<string, readonly (string | boolean)[]>>;
  readonly kind: ParameterKind;
  readonly columns?: Record<string, Parameter<TableCell>>;
  readonly identity?: string;
  readonly label: string;
  readonly labelTranslations?: Readonly<Record<string, string>>;
  readonly accept?: AssetAccept;
  readonly description?: string;
  readonly options?: readonly ParameterOption[];
  readonly presentation?: "select" | "buttons";
  readonly default?: T;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly animatable?: boolean;
  readonly defaultAnimation?: { keyframes: readonly DefaultKeyframe<T>[]; loop?: AnimationLoop };
  readonly component?: ComponentDefinition<any>;
  readonly initialProps?: Record<string, unknown>;
  readonly timing?: InstanceTiming;
  readonly editableTiming?: boolean;
  readonly presets?: Record<string, { label: string; values: Record<string, unknown> }>;
  readonly initialItems?: readonly Record<string, unknown>[];
  readonly minItems?: number;
  readonly maxItems?: number;
}
export type ParameterMap = Record<string, Parameter<any>>;
export type InferParameters<S extends ParameterMap> = {
  [K in keyof S]: S[K] extends Parameter<infer T> ? T : never;
};
/** Semantic data operations, validated against the host capability catalogue.
 * No filesystem, source, history or rendering operations are accepted here. */
type CommandTarget = {readonly instanceId?:string;readonly parameter:string;readonly time?:number;readonly timeSpace?:'project'|'local'};
type NativeTimeKeyCommand={readonly channel:'time-remap';readonly instanceId?:string;readonly time?:number;readonly timeSpace?:'project'|'local'};
/** A clipboard snapshot; offset is in the declared paste time space. */
export type CopiedKeyframe = {readonly instanceId:string;readonly offset:number;readonly easing:ParameterEasing} &
 ({readonly channel?:'parameter';readonly parameter:string;readonly effectId?:string;readonly name?:string;readonly value:EditableValue;readonly loop?:AnimationLoop}|
 {readonly channel:'time-remap';readonly parameter?:never;readonly effectId?:never;readonly name?:never;readonly value:number;readonly loop?:never;readonly curveSlice?:import('./time-remap.js').TimeRemapCurveSlice});
export type ComponentCommand =
 | (CommandTarget & {readonly type:'edit';readonly value:EditableValue})
 | (NativeTimeKeyCommand & {readonly type:'keyframe/set';readonly value?:number})
 | (NativeTimeKeyCommand & {readonly type:'keyframe/edit';readonly keyframeId:string;readonly value?:number;readonly easing?:ParameterEasing})
 | (NativeTimeKeyCommand & {readonly type:'keyframe/remove';readonly keyframeId:string})
 | (CommandTarget & {readonly type:'keyframe/set';readonly value?:EditableValue;readonly easing?:ParameterEasing})
 | (CommandTarget & {readonly type:'keyframe/remove';readonly keyframeId?:string})
 | (CommandTarget & {readonly type:'keyframe/edit';readonly keyframeId:string;readonly value?:EditableValue;readonly easing?:ParameterEasing})
 | (CommandTarget & {readonly type:'keyframe/loop';readonly loop:AnimationLoop|null})
 | {readonly type:'list';readonly ownerId?:string;readonly parameter:string;readonly operation:'add'|'remove'|'duplicate'|'move';readonly instanceId?:string;readonly index?:number;readonly preset?:string;readonly initialProps?:Record<string,EditableValue>}
 | ({readonly type:'timing';readonly instanceId:string} & ({readonly timing:InstanceTiming;readonly time?:never;readonly edge?:never;readonly timeSpace?:never}|{readonly timing?:never;readonly time:number;readonly edge:'start'|'end';readonly timeSpace:'project'|'parent'}))
 | {readonly type:'time-remap/stretch';readonly instanceId:string;readonly factor:number}
 | ({readonly type:'time-remap/retime';readonly instanceId:string}&import('./time-remap.js').TimeRemapRetimeAction)
 | {readonly type:'time-remap';readonly instanceId:string;readonly timeSpace?:'local';readonly remap:{readonly keyframes:readonly {id?:string;time:number;value:number;easing?:ParameterEasing;curveSlice?:import('./time-remap.js').TimeRemapCurveSlice}[]}|null}
 | {readonly type:'reset';readonly parameters?:readonly {instanceId?:string;parameter:string}[];readonly timings?:readonly string[]}
 | {readonly type:'stagger';readonly instanceIds:readonly string[];readonly start:number;readonly step:number}
 | (CommandTarget & {readonly type:'effects';readonly operation:'add';readonly effect:import('./effects.js').EffectSpec;readonly index?:number})
 | (CommandTarget & {readonly type:'effects';readonly operation:'remove'|'duplicate'|'move';readonly effectId:string;readonly index?:number})
 | (CommandTarget & {readonly type:'effects';readonly operation:'set'|'keyframe-set'|'keyframe-edit'|'keyframe-remove'|'loop';readonly effectId:string;readonly name:string;readonly value?:import('./effects.js').EffectValue;readonly keyframeId?:string;readonly easing?:ParameterEasing;readonly loop?:AnimationLoop|null})
 | (CommandTarget & {readonly type:'geometry';readonly operation:'set'|'resize'|'anchor'|'unit'|'aspect-lock';readonly value?:Partial<TransformValue>;readonly width?:number;readonly height?:number;readonly anchor?:{x:number;y:number};readonly unit?:import('./geometry.js').GeometryValue['unit'];readonly enabled?:boolean;readonly lockAspect?:boolean;readonly preserveAppearance?:boolean;readonly fixedFraction?:{x:number;y:number}})
 | (CommandTarget & {readonly type:'table';readonly rows?:readonly Record<string,TableCell>[];readonly text?:string;readonly delimiter?:','|'\t';readonly identity?:string;readonly columns?:Record<string,string>})
 | (CommandTarget & {readonly type:'sequence';readonly progress:string;readonly itemProgress:string;readonly modeParameter?:string;readonly timing:import('./sequence.js').SequenceTiming;readonly start:number;readonly end:number;readonly sampleRate?:number})
 | ({readonly type:'keyframes/selection';readonly timeSpace?:'project'|'local';readonly time?:number} & (
   {readonly operation:'paste';readonly keyframes:readonly CopiedKeyframe[];readonly time:number;readonly keys?:never} |
   ({readonly keys:readonly ({instanceId:string;keyframeId:string;occurrenceTime?:number}&({channel?:'parameter';parameter:string;effectId?:string;name?:string}|{channel:'time-remap'}))[]} & (
     {readonly operation:'scale';readonly anchor:number;readonly factor:number;readonly scaleLoopRanges?:boolean} |
     {readonly operation:'move'|'copy'|'easing'|'remove';readonly delta?:number;readonly easing?:ParameterEasing}
   ))
 ));
export interface ComponentActionContext {
  readonly instanceId:string; readonly time:number; readonly projectTime:number;
  read(reference:InstanceReference):Readonly<Record<string,unknown>>;
}
export interface ComponentAction<S extends ParameterMap> { label:string;description?:string;run(values:Readonly<InferParameters<S>>,context:ComponentActionContext):readonly ComponentCommand[] }
export interface ControlFieldBinding {
  readonly reference: InstanceReference;
  readonly parameter: string;
}
export interface ControlFieldOptions {
  /** Panel-specific presentation label; does not rename authored data. */
  readonly label?: string;
  /** Apply one native editor to these additional fields in the same atomic edit. */
  readonly linked?: readonly ControlFieldBinding[];
}
export interface ComponentControlProps<S extends ParameterMap> extends ComponentActionContext {
  readonly values:Readonly<InferParameters<S>>;
  readonly readonlyParameters:readonly string[];
  /** Current host UI language, for control chrome only; authored values stay unchanged. */
  readonly locale?:string;
  /** Render the host's ordinary inspector input inside a custom control. */
  renderField(reference:InstanceReference,parameter:string,options?:ControlFieldOptions):import("react").ReactNode;
  /** Navigate within the editor without changing authored data or history. */
  openPro(reference:InstanceReference,parameter?:string):Promise<void>;
  commit(commands:readonly ComponentCommand[]):Promise<void>;
  invoke(action:string):Promise<void>;
}
export interface ComponentControl<S extends ParameterMap> {
  label:string; description?:string; placement?:'inspector'|'toolbar'|'overlay'|'standard';
  parameters:readonly (keyof S & string)[];
  component:ComponentType<ComponentControlProps<S>>;
}
export interface OutputContext {
  readonly instanceId: string;
  readonly time: number;
  /** Read a declared numeric dependency at this instance's local MotionHarness seconds. */
  sampleNumber(parameter: string, localTime: number): number;
}
export type NamedOutputs<S extends ParameterMap> = Record<string, { readonly parameter: keyof S & string; readonly dependencies?:readonly (keyof S & string)[]; readonly evaluate: (values: Readonly<InferParameters<S>>, context: OutputContext) => EditableValue }>;
export interface VideoBinding {readonly asset:string;readonly startFrom?:string;readonly playbackRate?:string;readonly loop?:string;readonly hold?:string;readonly holdAt?:string}
export interface AudioBinding extends VideoBinding { readonly asset:string; readonly stream?:string; readonly volume?:string; readonly pan?:string; readonly muted?:string; readonly startFrom?:string; readonly fadeIn?:string; readonly fadeOut?:string; readonly pitchMode?:string }
export type ComponentDefinition<S extends ParameterMap = ParameterMap> = ComponentType<InferParameters<S>> & {
  readonly definition: { readonly video?:VideoBinding; readonly audio?: AudioBinding; readonly id: string; readonly parameters: S; readonly fonts?:readonly import("./fonts.js").FontDefinition[]; readonly outputs?: NamedOutputs<S>; readonly actions?: Record<string,ComponentAction<S>>; readonly controls?: Record<string,ComponentControl<S>> };
};
export interface Composition<S extends ParameterMap = ParameterMap> {
  readonly fonts?: readonly import("./fonts.js").FontDefinition[];
  readonly id: string;
  readonly component: ComponentDefinition<S>;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly duration: number;
}
export interface ParameterSchema {
  /** A null asset selects the component default instead of an original. */
  optional?: boolean;
  multiline?: boolean;
  basicProperty?: import("./basic-properties.js").BasicProperty;
  visibleWhen?: Record<string, (string | boolean)[]>;
  columns?: Record<string, ParameterSchema>;
  identity?: string;
  kind: ParameterKind;
  label: string;
  labelTranslations?: Readonly<Record<string, string>>;
  accept?: AssetAccept;
  description?: string;
  options?: readonly ParameterOption[];
  presentation?: "select" | "buttons";
  default?: EditableValue;
  min?: number;
  max?: number;
  step?: number;
  animatable?: boolean;
  defaultAnimation?: { keyframes: DefaultKeyframe<EditableValue>[]; loop?: AnimationLoop };
  componentId?: string;
  initialProps?: Record<string, EditableValue>;
  timing?: InstanceTiming;
  editableTiming?: boolean;
  presets?: Record<string, { label: string; values: Record<string, EditableValue> }>;
  initialItems?: Record<string, EditableValue>[];
  minItems?: number;
  maxItems?: number;
}
export interface CompositionSchema {
  cameraComponentId?:string;
  fonts?: readonly import("./fonts.js").FontDefinition[];
  version: 1;
  id: string;
  rootComponentId: string;
  settings: { width: number; height: number; fps: number; duration: number };
  components: Record<string, { video?:VideoBinding; audio?: AudioBinding; parameters: Record<string, ParameterSchema>; outputs?: Record<string, {parameter:string;dependencies?:string[]}>; actions?: Record<string,{label:string;description?:string}>; controls?: Record<string,{label:string;description?:string;placement:"inspector"|"toolbar"|"overlay"|"standard";parameters:string[]}> }>;
}
