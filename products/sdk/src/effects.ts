import { normalizeColor } from "./color.js";
import type { AnimationLoop, AssetReference, ParameterEasing } from './authoring-types.js';
import { isAssetReference } from './authoring-values.js';
import { isAnimationLoop } from './loop.js';
import { isParameterEasing } from './easing.js';
export type EffectValue = number | string | boolean | AssetReference | null;
export interface EffectParameter { kind:'number'|'text'|'color'|'boolean'|'select'|'asset'; default:EffectValue; min?:number;max?:number;options?:readonly string[] }
const n=(value:number,min?:number,max?:number)=>({kind:'number' as const,default:value,...(min===undefined?{}:{min}),...(max===undefined?{}:{max})});
const text=(value:string)=>({kind:'text' as const,default:value});
const color=(value:string)=>({kind:'color' as const,default:value});
const blendModes=['normal','multiply','screen','overlay','darken','lighten','color-dodge','color-burn','hard-light','soft-light','difference','exclusion','hue','saturation','color','luminosity'] as const;
const select=<const T extends readonly string[]>(value:T[number],options:T)=>({kind:'select' as const,default:value,options});
const asset={kind:'asset' as const,default:null};
const shadow={x:n(0),y:n(8),blur:n(16,0),spread:n(0),color:color('#000000'),alpha:{kind:'boolean' as const,default:false}};
export const EFFECT_DEFINITIONS = {
 blur:{radius:n(4,0)},
 'backdrop-blur':{radius:n(8,0)},
 'color-adjust':{brightness:n(0,-100),contrast:n(0,-100),saturation:n(0,-100),hue:n(0),grayscale:n(0,0,1),sepia:n(0,0,1)},
 shadow,
 'inner-shadow':{...shadow,y:n(0)},
 glow:{...shadow,y:n(0),blur:n(20,0),color:color('#c77a35')},
 'blend-mode':{mode:select('normal',blendModes)},
 'effect-mask':{mask:text('linear-gradient(#fff,#fff)'),size:text('100% 100%'),position:text('center')},
 'gradient-overlay':{gradient:text('linear-gradient(180deg, transparent, rgba(0,0,0,.45))')},
 vignette:{size:n(120,0),spread:n(20),color:color('rgba(0,0,0,.8)')},
 light:{x:n(50),y:n(20),radius:n(55,0),color:color('rgba(255,210,150,.4)')},
 grain:{amount:n(.16,0,1),frequency:n(.85,0),seed:n(1)},
 'texture-overlay':{asset,size:text('cover'),blendMode:select('overlay',blendModes)},
 'svg-distortion':{frequency:n(.015,0),octaves:n(2,1,10),scale:n(12),seed:n(1)},
 frame:{asset,width:n(12,0),color:color('#5b3820'),slice:n(30,0)},
} as const satisfies Record<string,Record<string,EffectParameter>>;
export type EffectType = keyof typeof EFFECT_DEFINITIONS;
type EffectParameterValue<P> = P extends {kind:'number'} ? number : P extends {kind:'boolean'} ? boolean : P extends {kind:'asset'} ? AssetReference<'image'>|null : P extends {kind:'select';options:readonly (infer V)[]} ? V : string;
export type EffectParams<K extends EffectType> = {-readonly [P in keyof typeof EFFECT_DEFINITIONS[K]]: EffectParameterValue<typeof EFFECT_DEFINITIONS[K][P]>};
type Intensity<K extends EffectType> = K extends 'blend-mode' ? {intensity?:never} : {intensity:number};
export type EffectSpec = {[K in EffectType]: {type:K;params?:Partial<EffectParams<K>>;enabled?:boolean} & Partial<Intensity<K>>}[EffectType];
export interface EffectTrack<T = number|string|boolean> { keyframes:{id:string;time:number;value:T;easing:ParameterEasing}[];loop?:AnimationLoop }
type ParameterTracks<K extends EffectType> = {-readonly [P in keyof typeof EFFECT_DEFINITIONS[K]]?: typeof EFFECT_DEFINITIONS[K][P] extends {kind:'number'|'color'|'boolean'|'select'} ? EffectTrack<EffectParameterValue<typeof EFFECT_DEFINITIONS[K][P]>> : never};
export type EffectInstance<K extends EffectType = EffectType> = {[T in K]: {
 id:string;type:T;enabled:boolean;params:EffectParams<T>;
 tracks?:ParameterTracks<T> & {enabled?:EffectTrack<boolean>} & (T extends 'blend-mode' ? {intensity?:never} : {intensity?:EffectTrack<number>});
} & Intensity<T>}[K];
export function effectParameter(type:EffectType,name:string):EffectParameter {
 if(!Object.hasOwn(EFFECT_DEFINITIONS,type))throw new Error('Unknown effect type');
 if(name==='enabled')return {kind:'boolean',default:true};if(name==='intensity'&&type!=='blend-mode')return n(1,0,1);
 const params=EFFECT_DEFINITIONS[type] as Record<string,EffectParameter>;
 if(!Object.hasOwn(params,name))throw new Error(`Unknown effect parameter: ${name}`);return params[name];
}
export function validateEffectValue(parameter:EffectParameter,value:unknown):asserts value is EffectValue {
 if(parameter.kind==='asset'){if(value!==null&&(!isAssetReference(value)||value.kind!=='image'))throw new Error('Effect requires a managed image original');return;}
 if(parameter.kind==='color'){normalizeColor(value as string);return;}
 if(parameter.kind==='number'){if(typeof value!=='number'||!Number.isFinite(value)||parameter.min!==undefined&&value<parameter.min||parameter.max!==undefined&&value>parameter.max)throw new Error('Invalid numeric effect value');return;}
 if(parameter.kind==='boolean'){if(typeof value!=='boolean')throw new Error('Invalid boolean effect value');return;}
 if(typeof value!=='string'||parameter.kind==='select'&&!parameter.options?.includes(value))throw new Error('Invalid effect text/option');
}
export function createEffect<K extends EffectType>(spec:Extract<EffectSpec,{type:K}>,id:string):EffectInstance<K> {
 if(!spec||!Object.hasOwn(EFFECT_DEFINITIONS,spec.type))throw new Error('Unknown effect type');
 for(const name of Object.keys(spec))if(!['type','params','enabled','intensity'].includes(name))throw new Error(`Unknown effect field: ${name}`);
 const params=Object.fromEntries(Object.entries(EFFECT_DEFINITIONS[spec.type]).map(([name,param])=>[name,structuredClone(param.default)]));
 if(spec.params!==undefined&&(!spec.params||typeof spec.params!=='object'||Array.isArray(spec.params)))throw new Error('Effect parameters must be an object');
 for(const [name,value] of Object.entries(spec.params??{})){if(!Object.hasOwn(params,name))throw new Error(`Unknown effect parameter: ${name}`);params[name]=structuredClone(value);}
 const result={id,type:spec.type,enabled:spec.enabled===undefined?true:spec.enabled,...(spec.type==='blend-mode'?{}:{intensity:spec.intensity===undefined?1:spec.intensity}),params};
 if(spec.type==='blend-mode'&&Object.hasOwn(spec,'intensity'))throw new Error('Blend mode has no intensity; use enabled or explicit GPU result mixing');
 validateEffectStack([result]);return result as EffectInstance<K>;
}
export function validateEffectStack(value:unknown):asserts value is EffectInstance[]{
 if(!Array.isArray(value)||value.length>128)throw new Error('Effects must be an array of at most 128 entries');
 const ids=new Set<string>();
 for(const item of value){
  if(!item||typeof item!=='object'||typeof item.id!=='string'||!item.id||['__proto__','constructor','prototype'].includes(item.id)||ids.has(item.id)||!Object.hasOwn(EFFECT_DEFINITIONS,item.type)||!item.params||typeof item.params!=='object'||Array.isArray(item.params))throw new Error('Invalid effect identity/type');ids.add(item.id);
  for(const name of Object.keys(item))if(!['id','type','enabled','intensity','params','tracks'].includes(name))throw new Error(`Unknown effect field: ${name}`);
  const declarations=EFFECT_DEFINITIONS[item.type as EffectType];
  if(Object.keys(item.params).length!==Object.keys(declarations).length)throw new Error('Effect parameters do not match its type');
  if(item.type==='blend-mode'&&Object.hasOwn(item,'intensity'))throw new Error('Blend mode has no intensity; use enabled or explicit GPU result mixing');
  validateEffectValue(effectParameter(item.type,'enabled'),item.enabled);
  if(item.type!=='blend-mode')validateEffectValue(effectParameter(item.type,'intensity'),item.intensity);
  for(const name of Object.keys(declarations)){if(!Object.hasOwn(item.params,name))throw new Error('Missing effect parameter');validateEffectValue(effectParameter(item.type,name),item.params[name]);}
  if(item.tracks!==undefined&&(!item.tracks||typeof item.tracks!=='object'||Array.isArray(item.tracks)))throw new Error('Invalid effect tracks');
  for(const [name,track] of Object.entries(item.tracks??{}) as [string,EffectTrack][]){
   const parameter=effectParameter(item.type,name);if(parameter.kind==='asset'||!['number','color','boolean','select'].includes(parameter.kind)||!track||!Array.isArray(track.keyframes)||!track.keyframes.length||track.loop!==undefined&&!isAnimationLoop(track.loop))throw new Error('Invalid effect animation');
   const keys=new Set<string>();let previous=-Infinity;
   for(const key of track.keyframes){if(Object.keys(key).some(name=>!['id','time','value','easing'].includes(name))||typeof key.id!=='string'||!key.id||keys.has(key.id)||!Number.isFinite(key.time)||key.time<=previous||!isParameterEasing(key.easing))throw new Error('Invalid effect keyframe');validateEffectValue(parameter,key.value);keys.add(key.id);previous=key.time;}
  }
 }
}
export function effectAssetReferences(effects:readonly EffectInstance[]):AssetReference[]{
 validateEffectStack(effects);const references:AssetReference[]=[];
 for(const item of effects)for(const [name,parameter] of Object.entries(EFFECT_DEFINITIONS[item.type]))if(parameter.kind==='asset'&&(item.params as Record<string,EffectValue>)[name])references.push((item.params as Record<string,EffectValue>)[name] as AssetReference);
 return references;
}

function freeze(value:unknown):void {if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}}
freeze(EFFECT_DEFINITIONS);
