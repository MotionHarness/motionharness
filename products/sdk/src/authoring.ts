import {TEXT_COMPONENT_ID,textContract} from './text-contract.js';
import {AUDIO_COMPONENT_ID,audioContract} from './audio-contract.js';
import { normalizeColor } from "./color.js";
import {CAMERA_COMPONENT_ID,cameraContract} from "./camera.js";
import { geometryValue, isGeometryValue, type GeometryValue } from "./geometry.js";
import { createEffect, validateEffectStack, type EffectSpec, type EffectInstance } from "./effects.js";
import { normalizeFontDefinitions } from "./fonts.js";
import { isAnimationLoop } from "./loop.js";
import { isParameterEasing } from "./easing.js";
import { createElement } from "react";
import type { ComponentType } from "react";
import type { ComponentAction, ComponentControl, NamedOutputs, TableCell, TableRow, AssetReference, AssetAccept, AssetKind, EditableValue, TransformValue, ComponentDefinition, Composition, CompositionSchema, InferParameters, InstanceReference, InstanceTiming, Parameter, ParameterMap, ParameterSchema } from "./authoring-types.js";

import { assetAccepts, isAssetReference, isTransformValue, validateTableValue } from "./authoring-values.js";
import { DefinitionBoundary } from "./authoring-runtime.js";

type AcceptedKind<A extends AssetAccept> = A extends readonly AssetKind[] ? A[number] : Extract<A,AssetKind>;
type TableParameters<C> = { [K in keyof C]: C[K] extends Parameter<infer T extends TableCell> ? T : never };
type Options<T> = Pick<Parameter<T>, 'label'|'labelTranslations'|'description'|'visibleWhen'|'animatable'|'defaultAnimation'> & { default: T };
type NumberOptions = Options<number> & Pick<Parameter<number>, 'min'|'max'|'step'|'basicProperty'>;
type BooleanOptions = Options<boolean> & {basicProperty?:'aspectLocked'};
function scalar<T>(kind: Parameter<T>["kind"], options: Options<T> & Partial<Parameter<T>>): Parameter<T> {
  return Object.freeze({ ...options, kind });
}
function normalizeLabelTranslations(value: unknown, path: string): Readonly<Record<string, string>> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error(`Invalid label translations: ${path}`);
  const entries = Object.entries(value);
  if (entries.some(([locale, label]) => !locale.trim() || typeof label !== "string" || !label.trim())) throw new Error(`Invalid label translations: ${path}`);
  return Object.fromEntries(entries);
}
export const field = Object.freeze({
  geometry: (options: Omit<Options<GeometryValue>, "default"> & {default?:Partial<GeometryValue>}) => scalar("geometry",{...options,default:geometryValue(options.default)}),
  effects: (options: {label:string;labelTranslations?:Readonly<Record<string,string>>;description?:string;initial?:readonly EffectSpec[]}):Parameter<EffectInstance[]> => Object.freeze({kind:"effects",label:options.label,...(options.labelTranslations!==undefined?{labelTranslations:options.labelTranslations}:{}),...(options.description?{description:options.description}:{}),default:(options.initial??[]).map((spec,index)=>createEffect(spec,`initial-${index}`))}),
  /** Static scalar rows with stable identities. initialRows contains plain column
   * values; components receive { id, values } rows. Read columns
   * through row.values and use row.id as the React key. Column types are inferred.
   * Set minItems when rendering assumes a minimum row count; check relationships
   * between rows through preview.
   * @example field.table({label:'Eras', identity:'year', minItems:2,
   * columns:{year:field.number({label:'Year',default:2000})},
   * initialRows:[{year:2000},{year:2026}]})
   * @example eras.map(row => <span key={row.id}>{row.values.year}</span>)
   */
  table<const C extends Record<string, Parameter<TableCell>>>(options: {
    label: string; labelTranslations?: Readonly<Record<string,string>>; description?: string; columns: C; identity: keyof C & string;
    initialRows?: readonly TableParameters<C>[]; minItems?: number; maxItems?: number;
  }): Parameter<TableRow<TableParameters<C>>[]> {
    const { initialRows = [], ...rest } = options;
    return Object.freeze({ ...rest, kind: 'table', default: initialRows.map((values, index) => ({ id: `initial-${index}`, values: { ...values } })) });
  },
  text: (options: Options<string>) => scalar("text", options),
  color: (options: Options<string>) => {normalizeColor(options.default);return scalar("color", options);},
  /** Numeric bounds constrain saved values and keyframes. step is a UI
   * increment, not an integer constraint. Check visual results in preview.
   * @example field.number({label:'Duration',default:2,min:0.5,max:4,step:0.1})
   */
  number: (options: NumberOptions) => scalar("number", options),
  boolean: (options: BooleanOptions) => scalar("boolean", options),
  select<const T extends readonly { label: string; value: string }[]>(options: Omit<Options<NoInfer<T[number]["value"]>>, "options"> & { options: T; presentation?: "select"|"buttons" }): Parameter<T[number]["value"]> {
    return scalar<T[number]["value"]>("select", { ...options, options: Object.freeze(options.options.map(option => Object.freeze({ ...option }))) });
  },
  transform: (options: Omit<Options<TransformValue>, "default"> & { default?: Partial<TransformValue> }) => scalar("transform", {
    ...options, default: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, ...options.default },
  }),
  asset: <const A extends AssetAccept>(options: { label: string; labelTranslations?: Readonly<Record<string,string>>; description?: string; default: NoInfer<AssetReference<AcceptedKind<A>>>; accept: A }): Parameter<AssetReference<AcceptedKind<A>>> => Object.freeze({ ...options, accept: Array.isArray(options.accept) ? Object.freeze([...options.accept]) : options.accept, kind: "asset" }),
  component<S extends ParameterMap>(options: {
    label: string; labelTranslations?: Readonly<Record<string,string>>; description?: string; component: ComponentDefinition<S>; initialProps?: Partial<InferParameters<S>>; timing?: InstanceTiming; editableTiming?: boolean;
  }): Parameter<InstanceReference<S>> {
    return Object.freeze({ ...options, kind: "component" });
  },
  componentList<S extends ParameterMap>(options: {
    label: string; labelTranslations?: Readonly<Record<string,string>>; description?: string; component: ComponentDefinition<S>;
    presets?: Record<string, { label: string; values: Partial<InferParameters<S>> }>;
    initialItems?: readonly Partial<InferParameters<S>>[]; minItems?: number; maxItems?: number;
    timing?: InstanceTiming; editableTiming?: boolean;
  }): Parameter<InstanceReference<S>[]> {
    return Object.freeze({ ...options, kind: "component-list" });
  },
});
export function defineParameters<const S extends ParameterMap>(parameters: S): S {
  return Object.freeze({ ...parameters }) as S;
}
export function defineComponent<const S extends ParameterMap>(options: {
  id: string; parameters: S; component: ComponentType<InferParameters<S>>;
  audio?: import("./authoring-types.js").AudioBinding;
  video?: import("./authoring-types.js").VideoBinding;
  fonts?: readonly import("./fonts.js").FontDefinition[];
  computed?: NamedOutputs<S>;
  actions?: Record<string,ComponentAction<S>>;
  controls?: Record<string,ComponentControl<S>>;
}): ComponentDefinition<S> {
  if(Object.hasOwn(options,'outputs'))throw new Error('Use computed declarations with explicit dependencies');
  const parameters = defineParameters(options.parameters);
  const Component = (props: InferParameters<S>) => createElement(DefinitionBoundary, { id: options.id }, createElement(options.component, props));
  return Object.assign(Component, { definition: Object.freeze({ id: options.id, parameters, ...(options.audio?{audio:Object.freeze({...options.audio})}:{}), ...(options.video?{video:Object.freeze({...options.video})}:{}), ...(options.fonts?{fonts:normalizeFontDefinitions(options.fonts)}:{}), ...(options.actions ? {actions:Object.freeze({...options.actions})} : {}), ...(options.controls ? {controls:Object.freeze({...options.controls})} : {}), ...(options.computed ? { outputs: Object.freeze({...options.computed}) } : {}) }) });
}
export function defineComposition<S extends ParameterMap>(composition: Composition<S>): Composition<S> {
  return Object.freeze({ ...composition });
}

const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
function identifier(value: string) {
  if (!value || ["__proto__", "constructor", "prototype"].includes(value)) throw new Error(`Invalid declaration identifier: ${value}`);
}
function validateDefault(parameter: ParameterSchema, value: unknown, path: string) {
  if (parameter.kind === "color") { normalizeColor(value as string); return; }
  if (parameter.kind === "geometry") { if(!isGeometryValue(value))throw new Error(`Invalid geometry at ${path}`);return; }
  if (parameter.kind === "effects") { validateEffectStack(value); return; }
  if (parameter.kind === "table") { validateTableValue(parameter, value, path); return; }
  if (parameter.kind === "select") {
    if (typeof value !== "string" || !parameter.options?.some(option => option.value === value)) throw new Error(`Invalid option value at ${path}`);
    return;
  }
  if (parameter.kind === "asset") {
    if (!isAssetReference(value) || !assetAccepts(parameter.accept, value.kind)) throw new Error(`Invalid asset at ${path}`);
    return;
  }
  if (parameter.kind === "transform") {
    if (!isTransformValue(value)) throw new Error(`Invalid transform at ${path}`);
    return;
  }
  const type = parameter.kind === "number" ? "number" : parameter.kind === "boolean" ? "boolean" : "string";
  if (typeof value !== type || typeof value === "number" && (!Number.isFinite(value) || parameter.min !== undefined && value < parameter.min || parameter.max !== undefined && value > parameter.max)) {
    throw new Error(`Invalid parameter value at ${path}`);
  }
}
/** Called by Builder in a browser after normal module evaluation. No AST metadata evaluation. */
export function discoverComposition(composition: Composition<any>): CompositionSchema {
  identifier(composition.id);
  const { width, height, fps, duration } = composition;
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0) || ![fps, duration].every(value => Number.isFinite(value) && value > 0)) throw new Error("Invalid composition dimensions or timing");
  const components: CompositionSchema["components"] = {};
  const collectedFonts = [...(composition.fonts??[])];
  const definitions = new Map<string, ComponentDefinition<any>>();
  const visiting = new Set<string>();
  function visit(component: ComponentDefinition<any>) {
    const definition = component.definition;
    if (!definition) throw new Error("Editable component has no parameter contract");
    identifier(definition.id);
    if (visiting.has(definition.id)) throw new Error(`Recursive instance contract: ${definition.id}`);
    const previous = definitions.get(definition.id);
    if (previous) {
      if (previous !== component) throw new Error(`Duplicate component declaration: ${definition.id}`);
      return;
    }
    definitions.set(definition.id, component);
    for(const font of definition.fonts??[])if(!collectedFonts.some(existing=>JSON.stringify(existing)===JSON.stringify(font)))collectedFonts.push(font);
    visiting.add(definition.id);
    const parameters: Record<string, ParameterSchema> = {};
    for (const [key, source] of Object.entries(definition.parameters) as [string, Parameter<any>][]) {
      identifier(key);
      if (typeof source.label !== "string" || !source.label) throw new Error(`Missing parameter label: ${definition.id}.${key}`);
      if (!["geometry", "effects", "table", "text", "color", "number", "boolean", "select", "component", "component-list", "transform", "asset"].includes(source.kind)) throw new Error(`Unsupported parameter: ${key}`);
      const parameter: ParameterSchema = { kind: source.kind, label: source.label };
      if(source.basicProperty!==undefined){
        if((source.basicProperty==='aspectLocked'?source.kind!=='boolean':source.kind!=='number')||!["x","y","scaleX","scaleY","rotation","skew","anchorX","anchorY","opacity","width","height","aspectLocked"].includes(source.basicProperty))throw new Error(`Invalid basic property binding: ${key}`);
        parameter.basicProperty=source.basicProperty;
      }
      if (source.labelTranslations !== undefined) parameter.labelTranslations = normalizeLabelTranslations(source.labelTranslations, `${definition.id}.${key}`);
      if (source.visibleWhen !== undefined) {
        if (!source.visibleWhen || typeof source.visibleWhen !== 'object' || Array.isArray(source.visibleWhen)) throw new Error(`Invalid visibility condition: ${key}`);
        parameter.visibleWhen = {};
        for (const [dependency, allowed] of Object.entries(source.visibleWhen)) {
          const target: Parameter<unknown> | undefined = definition.parameters[dependency];
          if (!own(definition.parameters,dependency) || dependency===key || !target || !['boolean','select'].includes(target.kind) || target.animatable || target.defaultAnimation || !Array.isArray(allowed) || !allowed.length || allowed.some(value=>target.kind==='boolean'?typeof value!=='boolean':!target.options?.some(option=>option.value===value))) throw new Error(`Invalid visibility dependency: ${key}.${dependency}`);
          parameter.visibleWhen[dependency] = [...allowed];
        }
      }
      if (source.kind === "effects" && (source.animatable || source.defaultAnimation)) throw new Error("Animate effect parameters, not the whole stack");
      if (source.kind === 'table') {
        if (!source.columns || !Object.keys(source.columns).length || Object.values(source.columns).some(column => !['text','color','number','boolean','select'].includes(column.kind) || column.animatable || column.defaultAnimation) || source.animatable || source.defaultAnimation) throw new Error(`Table columns must be static scalar fields: ${key}`);
        const columnComponent = defineComponent({ id: 'columns', parameters: source.columns, component: () => null });
        parameter.columns = discoverComposition(defineComposition({ id: 'columns', component: columnComponent, width: 1, height: 1, fps: 1, duration: 1 })).components.columns.parameters;
        if (!source.identity || !own(parameter.columns, source.identity) || !['text','number'].includes(parameter.columns[source.identity].kind)) throw new Error(`Table requires a text/number identity column: ${key}`);
        parameter.identity = source.identity;
        for (const bound of ['minItems','maxItems'] as const) {
          if (source[bound] !== undefined && (!Number.isSafeInteger(source[bound]) || source[bound]! < 0)) throw new Error(`Invalid table bound: ${key}`);
          if (source[bound] !== undefined) parameter[bound] = source[bound];
        }
      }
      if (source.kind === "select") {
        if (!Array.isArray(source.options) || !source.options.length || source.options.some(option => !option || typeof option.label !== "string" || !option.label.trim() || typeof option.value !== "string") || new Set(source.options.map(option => option.value)).size !== source.options.length) throw new Error(`Invalid select options: ${key}`);
        if (source.presentation !== undefined && !["select", "buttons"].includes(source.presentation)) throw new Error(`Invalid select presentation: ${key}`);
        parameter.options = source.options.map(({ label, value, labelTranslations }) => ({ label, value, ...(labelTranslations !== undefined ? {labelTranslations: normalizeLabelTranslations(labelTranslations, `${definition.id}.${key}.${value}`)} : {}) }));
        parameter.presentation = source.presentation ?? "select";
      }
      if (source.kind === "asset") {
        const accepted = Array.isArray(source.accept) ? source.accept : [source.accept];
        if (!accepted.length || accepted.length > 4 || new Set(accepted).size !== accepted.length || accepted.some(kind => !["image", "font", "video", "audio"].includes(kind ?? "")) || source.animatable || source.defaultAnimation) throw new Error(`Asset fields require an accepted type and cannot be animated: ${key}`);
        parameter.accept = Array.isArray(source.accept) ? [...source.accept].sort() : source.accept;
      }
      if (source.description !== undefined) parameter.description = source.description;
      if (source.kind === "component" || source.kind === "component-list") {
        if (!source.component) throw new Error(`Missing component: ${key}`);
        visit(source.component);
        parameter.componentId = source.component.definition.id;
        if (source.timing) {
          if (!Number.isFinite(source.timing.start) || source.timing.offset !== undefined && !Number.isFinite(source.timing.offset) || source.timing.duration !== undefined && (!Number.isFinite(source.timing.duration) || source.timing.duration <= 0)) throw new Error(`Invalid timing: ${key}`);
          parameter.timing = { ...source.timing };
        }
        if (source.editableTiming !== undefined) parameter.editableTiming = source.editableTiming;
        const normalizeInitial = (input: Record<string, unknown>) => {
          const result: Record<string, EditableValue> = {};
          for (const [name, value] of Object.entries(input)) {
            const contract = components[parameter.componentId!].parameters[name];
            if (!own(components[parameter.componentId!].parameters, name) || contract.kind === "component" || contract.kind === "component-list") throw new Error(`Invalid initial property: ${key}.${name}`);
            validateDefault(contract, value, `${key}.${name}`);
            result[name] = structuredClone(value) as EditableValue;
          }
          return result;
        };
        if (source.kind === "component") parameter.initialProps = normalizeInitial(source.initialProps ?? {});
        else {
          for (const bound of ["minItems", "maxItems"] as const) {
            const value = source[bound];
            if (value !== undefined) {
              if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid list bound: ${key}`);
              parameter[bound] = value;
            }
          }
          parameter.initialItems = (source.initialItems ?? []).map(normalizeInitial);
          if (source.presets !== undefined) {
            if (!source.presets || typeof source.presets !== "object" || Array.isArray(source.presets)) throw new Error(`Invalid list presets: ${key}`);
            parameter.presets = {};
            for (const [id, preset] of Object.entries(source.presets)) {
              identifier(id);
              if (!preset || typeof preset.label !== "string" || !preset.label.trim() || !preset.values || typeof preset.values !== "object" || Array.isArray(preset.values)) throw new Error(`Invalid list preset: ${key}.${id}`);
              parameter.presets[id] = {label:preset.label, values:normalizeInitial(preset.values)};
            }
          }
          if (parameter.initialItems.length < (parameter.minItems ?? 0) || parameter.initialItems.length > (parameter.maxItems ?? Infinity)) throw new Error(`Initial list violates bounds: ${key}`);
        }
      } else {
        for (const name of ["min", "max", "step"] as const) {
          if (source[name] !== undefined) {
            if (source.kind !== "number" || !Number.isFinite(source[name])) throw new Error(`Invalid ${name}: ${key}`);
            parameter[name] = source[name];
          }
        }
        if (parameter.min !== undefined && parameter.max !== undefined && parameter.min > parameter.max || parameter.step !== undefined && parameter.step <= 0) throw new Error(`Invalid numeric range: ${key}`);
        if (source.animatable !== undefined) parameter.animatable = source.animatable;
        validateDefault(parameter, source.default, key);
        parameter.default = structuredClone(source.default);
        if (source.defaultAnimation) {
          if (!source.animatable || !source.defaultAnimation.keyframes.length) throw new Error(`Default animation requires an animatable parameter and keyframes: ${key}`);
          if (source.defaultAnimation.loop !== undefined && !isAnimationLoop(source.defaultAnimation.loop)) throw new Error(`Invalid default loop: ${key}`);
          let previous = -Infinity;
          parameter.defaultAnimation = { ...(source.defaultAnimation.loop ? { loop: structuredClone(source.defaultAnimation.loop) } : {}), keyframes: source.defaultAnimation.keyframes.map(frame => {
            if (!Number.isFinite(frame.time) || frame.time <= previous || frame.easing !== undefined && !isParameterEasing(frame.easing)) throw new Error(`Invalid default keyframe: ${key}`);
            validateDefault(parameter, frame.value, key);
            if(parameter.kind==="geometry"&&((frame.value as GeometryValue).unit!==(parameter.default as GeometryValue).unit||(frame.value as GeometryValue).aspectLocked!==(parameter.default as GeometryValue).aspectLocked))throw new Error("Geometry keyframes must share their base unit and aspect lock");
            previous = frame.time;
            return { time: frame.time, value: structuredClone(frame.value), ...(frame.easing ? { easing: structuredClone(frame.easing) } : {}) };
          }) };
        }
      }
      parameters[key] = parameter;
    }
    const outputs: Record<string,{parameter:string;dependencies?:string[]}> = {}, targets = new Set<string>();
    for (const [name, output] of Object.entries(definition.outputs ?? {})) {
      identifier(name);
      const target = output && own(parameters,output.parameter) ? parameters[output.parameter] : undefined;
      if (!target || ['effects','asset','table','component','component-list'].includes(target.kind) || target.defaultAnimation || typeof output.evaluate !== 'function' || targets.has(output.parameter)) throw new Error(`Invalid named output: ${definition.id}.${name}`);
      targets.add(output.parameter); if(output.dependencies?.some(dependency=>!own(parameters,dependency)))throw new Error(`Unknown computed dependency: ${name}`);
      outputs[name] = {parameter:output.parameter,...(output.dependencies?{dependencies:[...output.dependencies]}:{})};
    }
    if (definition.audio) {
      const binding=definition.audio, kinds:Record<string,string>={asset:'asset',volume:'number',pan:'number',muted:'boolean',startFrom:'number',fadeIn:'number',fadeOut:'number',pitchMode:'select',stream:'number',playbackRate:'number',loop:'boolean',hold:'boolean',holdAt:'number'};
      if(!binding.asset)throw new Error(`Audio requires an asset binding: ${definition.id}`);
      for(const [role,name] of Object.entries(binding)) {
        const parameter=parameters[name];
        if(!kinds[role]||!parameter||parameter.kind!==kinds[role])throw new Error(`Invalid audio binding: ${definition.id}.${role}`);
        if((role==='pitchMode'||role==='stream')&&(parameter.animatable||targets.has(name)||parameter.defaultAnimation))throw new Error('Audio pitch mode must be static');
      }
    }
    if(definition.video){
      const roles:Record<string,string>={asset:'asset',startFrom:'number',playbackRate:'number',loop:'boolean',hold:'boolean',holdAt:'number'};
      if(!definition.video.asset)throw new Error('Video requires an asset binding');
      for(const [role,name] of Object.entries(definition.video))if(!roles[role]||parameters[name]?.kind!==roles[role])throw new Error(`Invalid video binding: ${definition.id}.${role}`);
    }
    const actions: NonNullable<CompositionSchema['components'][string]['actions']> = {};
    for (const [name,action] of Object.entries(definition.actions??{})) {
      identifier(name); if(!action||typeof action.label!=='string'||!action.label.trim()||typeof action.run!=='function'||action.description!==undefined&&typeof action.description!=='string')throw new Error(`Invalid component action: ${name}`);
      actions[name]={label:action.label,...(action.description?{description:action.description}:{})};
    }
    const controls: NonNullable<CompositionSchema['components'][string]['controls']> = {};
    for (const [name,control] of Object.entries(definition.controls??{})) {
      identifier(name); const placement=control?.placement??'inspector';
      const renderer=control?.component as any;const validRenderer=typeof renderer==='function'||renderer&&typeof renderer==='object'&&['react.memo','react.lazy','react.forward_ref'].some(kind=>renderer.$$typeof===Symbol.for(kind));
      if(!control||typeof control.label!=='string'||!control.label.trim()||!validRenderer||!['inspector','toolbar','overlay','standard'].includes(placement)||!Array.isArray(control.parameters)||new Set(control.parameters).size!==control.parameters.length||control.parameters.some(key=>!own(parameters,key))||control.description!==undefined&&typeof control.description!=='string')throw new Error(`Invalid component control: ${name}`);
      controls[name]={label:control.label,placement,parameters:[...control.parameters],...(control.description?{description:control.description}:{})};
    }
    components[definition.id] = { parameters, ...(definition.audio?{audio:definition.audio}:{}), ...(definition.video?{video:definition.video}:{}), ...(Object.keys(actions).length?{actions}:{}), ...(Object.keys(controls).length?{controls}:{}), ...(Object.keys(outputs).length ? {outputs} : {}) };
    visiting.delete(definition.id);
  }
  visit(composition.component);
  if(Object.hasOwn(components,CAMERA_COMPONENT_ID))throw new Error("Reserved camera component identity");
  components[CAMERA_COMPONENT_ID]=cameraContract();
  if(Object.hasOwn(components,AUDIO_COMPONENT_ID))throw new Error('Reserved audio component identity');
  components[AUDIO_COMPONENT_ID]=audioContract();
  if(Object.hasOwn(components,TEXT_COMPONENT_ID))throw new Error("Reserved text component identity");
  components[TEXT_COMPONENT_ID]=textContract();
  return {cameraComponentId:CAMERA_COMPONENT_ID, ...(collectedFonts.length ? { fonts: normalizeFontDefinitions(collectedFonts) } : {}), version: 1, id: composition.id, rootComponentId: composition.component.definition.id, settings: { width, height, fps, duration }, components };
}
