import type { DomTextureCache } from './dom-texture-cache.js';
import { beginMetric, endMetric } from '../performance.js';
declare const __MH_PERF__: boolean;
import type { TextureOptions, TextureFrame } from '@motionharness/sdk';
const fontIds=new WeakMap<FontFace,number>();let nextFontId=0;
const fontIdentity=(face:FontFace)=>{let id=fontIds.get(face);if(id===undefined){id=++nextFontId;fontIds.set(face,id);}return id;};
type StyleSchema={count:number;complete:boolean;properties:string[]};
const styleSchemas=new WeakMap<Document,StyleSchema>();
function styleSchema(document:Document,style:CSSStyleDeclaration):StyleSchema{
 let schema=styleSchemas.get(document);if(schema)return schema;
 const names=Array.from(style).filter(name=>!name.startsWith('--'));
 schema={count:names.length,complete:names.includes('fill')&&names.includes('width'),properties:names.filter(name=>!name.startsWith('animation')&&!name.startsWith('transition'))};
 styleSchemas.set(document,schema);return schema;
}
// Canvas origin cleanliness depends on the source image, not destination size.
// Check that source on a tiny readback surface so the full output remains on GPU.
function assertReadableImage(image:HTMLImageElement) {
 const probe=document.createElement('canvas');probe.width=probe.height=1;
 try {
  const context=probe.getContext('2d',{willReadFrequently:true});
  if(!context)throw new Error('Texture readability check unavailable');
  context.drawImage(image,0,0,1,1);context.getImageData(0,0,1,1);
 } finally {probe.width=probe.height=0;}
}
const finite=(...values:number[])=>{if(!values.every(Number.isFinite))throw new Error('Texture geometry must be finite');};
export async function rasterizeDomTexture(element:Element,options:TextureOptions,context:{version:number;time:number;pixelRatio:number;signal:AbortSignal;cache?:DomTextureCache;isCurrent?:()=>boolean;sceneRoot?:Element;fontCss?:(families:readonly string[])=>Promise<string>}):Promise<TextureFrame>{
 const timed=async<T>(stage:string,work:()=>Promise<T>):Promise<T>=>{const token=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;try{return await work();}finally{if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(token,stage);}};
 const {signal}=context;signal.throwIfAborted();
 const abortable=<T>(work:Promise<T>):Promise<T>=>{let abort:()=>void=()=>{};return Promise.race([work,new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]).finally(()=>signal.removeEventListener('abort',abort));};
 if(!(element instanceof HTMLElement)&&!(element instanceof SVGSVGElement))throw new Error('Texture source must be an HTML box or SVG root');
 const excludedNodes=options.exclude??[];
 element.getBoundingClientRect();
 const images=[...(element instanceof HTMLImageElement?[element]:[]),...element.querySelectorAll<HTMLImageElement>('img')].filter(image=>!excludedNodes.some(exclude=>exclude===image||exclude.contains(image)));
 await (typeof __MH_PERF__!=='undefined'&&__MH_PERF__?timed('dom.assets-ready',()=>abortable(Promise.all([document.fonts.ready,...images.filter(image=>!image.complete||!image.naturalWidth).map(image=>image.decode())]))):abortable(Promise.all([document.fonts.ready,...images.filter(image=>!image.complete||!image.naturalWidth).map(image=>image.decode())])));signal.throwIfAborted();
 const computed=getComputedStyle(element),box=(name:'width'|'height')=>{const value=parseFloat(computed[name]);if(Number.isFinite(value)&&value>0)return value+(computed.boxSizing==='border-box'?0:name==='width'?parseFloat(computed.paddingLeft)+parseFloat(computed.paddingRight)+parseFloat(computed.borderLeftWidth)+parseFloat(computed.borderRightWidth):parseFloat(computed.paddingTop)+parseFloat(computed.paddingBottom)+parseFloat(computed.borderTopWidth)+parseFloat(computed.borderBottomWidth));return name==='width'?element.getBoundingClientRect().width:element.getBoundingClientRect().height;};
 const width=options.width??box('width'),height=options.height??box('height'),region=options.region??{x:0,y:0,width,height},ratio=options.pixelRatio??context.pixelRatio;
 finite(width,height,region.x,region.y,region.width,region.height,ratio);if(Math.min(width,height,region.width,region.height,ratio)<=0)throw new Error('Texture dimensions and density must be positive');
 const pixelWidth=Math.ceil(region.width*ratio),pixelHeight=Math.ceil(region.height*ratio);if(!Number.isSafeInteger(pixelWidth)||!Number.isSafeInteger(pixelHeight)||pixelWidth>32767||pixelHeight>32767)throw new Error('Texture dimensions exceed canvas limits');
 const excluded=new Set(options.exclude??[]),families=new Set<string>(),svgDependencies=new Set<string>(),embedded=new Map<string,Promise<string>>();
 // Exact resolved-style snapshots permit early reuse without MutationObserver
 // heuristics. Dynamic media, external SVG references and mutable URLs still use
 // the full capture path. Inherited CSS and generated content enter the key.
 const styleSnapshots=new Map<Element,Map<string,string>>();
 const styleText=(source:Element,pseudo?:string)=>{
  const key=pseudo??'',byPseudo=styleSnapshots.get(source)??new Map<string,string>();styleSnapshots.set(source,byPseudo);
  const previous=byPseudo.get(key);if(typeof previous==='string')return previous;
  const style=getComputedStyle(source,pseudo),schema=styleSchema(source.ownerDocument,style),declarations:string[]=[];
  for(const family of style.fontFamily.split(','))families.add(family.trim().replace(/^['"]|['"]$/g,''));
  for(const name of (schema.complete?schema.properties:Array.from(style).filter(name=>!name.startsWith('animation')&&!name.startsWith('transition'))))declarations.push(`${name}:${style.getPropertyValue(name)};`);
  // CSSOM lists custom properties after the supported standard longhands.
  for(let i=schema.count,count=style.length;i<count;i++){const name=style.item(i);if(name.startsWith('--'))declarations.push(`${name}:${style.getPropertyValue(name)};`);}
  const text=declarations.join('');byPseudo.set(key,text);return text;
 };
 let earlyKey:string|undefined,preparedFontCss:string|undefined;
 if(context.cache&&!options.exclude?.length&&!element.matches('canvas,video,input,textarea,select,iframe,object,embed,animate,animateTransform,animateMotion,set')&&!element.querySelector('canvas,video,input,textarea,select,iframe,object,embed,animate,animateTransform,animateMotion,set')&&!(element instanceof HTMLCanvasElement)&&!(element instanceof HTMLVideoElement)){
  const parts:string[]=[];let reusable=true;
  for(const node of [element,...element.querySelectorAll('*')]){
   if(node instanceof SVGElement&&node.hasAttribute('href')){const href=node.getAttribute('href')!;if(!href.startsWith('data:')&&!href.startsWith('blob:')){reusable=false;break;}}
   if(node instanceof SVGElement&&node.hasAttribute('xlink:href')){reusable=false;break;}
   if(node.shadowRoot||customElements.get(node.localName)||node.hasAttribute('is')){reusable=false;break;}
   if(node instanceof HTMLImageElement){const src=node.currentSrc||node.src;if(!src.startsWith('data:')&&!src.startsWith('blob:')){reusable=false;break;}parts.push(src);}
   const own=styleText(node);parts.push(own);
   // CSS URLs can refer outside this subtree; keep their original capture path.
   if(own.includes('url(')){reusable=false;break;}
   for(const pseudo of ['::before','::after']){const content=getComputedStyle(node,pseudo).content;if(content&&!['none','normal'].includes(content)){const text=styleText(node,pseudo);parts.push(pseudo,text);if(text.includes('url('))reusable=false;}}
  }
  if(reusable){
   preparedFontCss=context.fontCss?await abortable(context.fontCss([...families])):'';
   // FontFace object identity changes on replacement, including equal family names.
   const fonts=Array.from(document.fonts).map(face=>[fontIdentity(face),face.status,face.family,face.style,face.weight,face.stretch,face.unicodeRange]);
   earlyKey=JSON.stringify([element.outerHTML,parts,fonts,preparedFontCss,width,height,region,ratio]);
   const canvas=document.createElement('canvas');canvas.width=pixelWidth;canvas.height=pixelHeight;
   if(context.cache.raster(earlyKey,canvas)){signal.throwIfAborted();return Object.freeze({version:context.version,source:canvas,width:region.width,height:region.height,pixelWidth,pixelHeight,pixelRatio:ratio,time:context.time,colorSpace:'srgb',origin:Object.freeze({x:region.x,y:region.y})});}
   canvas.width=canvas.height=0;
  }
 }

 const dataUrl=(url:string)=>{
  if(url.startsWith('data:'))return Promise.resolve(url);
  const cached=context.cache?.resource(url);if(cached!==undefined)return Promise.resolve(cached);
  let result=embedded.get(url);if(!result){result=fetch(url,{signal}).then(async response=>{if(!response.ok)throw new Error(`Texture resource unavailable: ${response.status} ${url}`);const blob=await response.blob();return await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>{const value=String(reader.result);if(!signal.aborted)context.cache?.storeResource(url,value);resolve(value);};reader.onerror=()=>reject(new Error('Texture resource cannot be read'));reader.readAsDataURL(blob);});});embedded.set(url,result);}return result;
 };
 const definition=(id:string)=>Array.from(context.sceneRoot?.querySelectorAll('[id]')??[]).find(node=>node.id===id)??document.getElementById(id);
 const remember=(fragment:string)=>{const id=decodeURIComponent(fragment.slice(1)),target=definition(id);if(target instanceof SVGElement&&(!element.contains(target)||[...excluded].some(item=>item.contains(target)))){if(context.sceneRoot&&!context.sceneRoot.contains(target))throw new Error('SVG texture dependency belongs to another Scene');svgDependencies.add(id);}};
 const urls=async(value:string,base=element.ownerDocument.baseURI)=>{
  const matches=[...value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)];let result=value;
  for(const match of matches){const raw=match[2];let url:URL;try{url=new URL(raw,base);}catch{throw new Error('Invalid texture resource URL');}
   const samePage=url.origin===location.origin&&url.pathname===location.pathname&&url.search===location.search;
   if(raw.startsWith('#')||samePage&&url.hash){remember(url.hash||raw);result=result.replace(match[0],`url(${url.hash||raw})`);continue;}
   result=result.replace(match[0],`url("${await dataUrl(url.href)}")`);
  }return result;
 };
 async function styles(source:Element,target:HTMLElement|SVGElement,pseudo?:'::before'|'::after'){
  const text=styleText(source,pseudo);
  target.style.cssText=text.includes('url(')?await urls(text):text;
  target.style.animation='none';target.style.transition='none';target.style.caretColor='transparent';
 }
 function pseudoText(value:string,source:Element){if(value.startsWith('attr('))return source.getAttribute(value.slice(5,-1))??'';if(!/^(['"]).*\1$/.test(value))throw new Error('Unsupported generated text in DOM texture');return value.slice(1,-1).replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi,(_m,hex,char)=>hex?String.fromCodePoint(parseInt(hex,16)):char);}
 async function clone(source:Node,resource=false):Promise<Node|null>{
  signal.throwIfAborted();if(source.nodeType===Node.TEXT_NODE)return document.createTextNode(source.textContent??'');if(!(source instanceof Element))return null;
  if(!resource&&excluded.has(source)||['SCRIPT','STYLE','LINK','NOSCRIPT'].includes(source.tagName))return null;
  if(source.shadowRoot||customElements.get(source.localName)||source.hasAttribute('is')||['IFRAME','OBJECT','EMBED'].includes(source.tagName))throw new Error('Embedded/shadow documents require an explicit image or Canvas texture source');
  let target:HTMLElement|SVGElement;
  if(source instanceof HTMLCanvasElement||source instanceof HTMLVideoElement){
   if(source instanceof HTMLVideoElement&&(!source.paused||source.seeking||source.readyState<2))throw new Error('Video texture input must be prepared by MotionHarness time');
   const canvas=document.createElement('canvas');canvas.width=source instanceof HTMLCanvasElement?source.width:source.videoWidth;canvas.height=source instanceof HTMLCanvasElement?source.height:source.videoHeight;
   const encodeMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;
   if(!canvas.width||!canvas.height)throw new Error('Texture media is not prepared');canvas.getContext('2d')!.drawImage(source,0,0);const image=document.createElement('img');image.src=canvas.toDataURL('image/png');canvas.width=canvas.height=0;target=image;if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(encodeMetric,'dom.canvas-encode');
  }else{target=source.cloneNode(false) as HTMLElement|SVGElement;for(const attribute of [...target.attributes])if(/^on/i.test(attribute.name))target.removeAttribute(attribute.name);}
  await styles(source,target);
  if(source instanceof HTMLImageElement){signal.throwIfAborted();target.removeAttribute('srcset');target.setAttribute('src',await dataUrl(source.currentSrc||source.src));}
  if(source instanceof SVGImageElement){const href=source.href.baseVal;if(href)target.setAttribute('href',await dataUrl(new URL(href,document.baseURI).href));target.removeAttribute('xlink:href');}
  if(source instanceof SVGUseElement&&source.href.baseVal.startsWith('#'))remember(source.href.baseVal);
  if(source instanceof HTMLInputElement)target.setAttribute('value',source.value);
  if(source instanceof HTMLTextAreaElement)target.textContent=source.value;
  const generated=async(which:'::before'|'::after')=>{if(!(source instanceof HTMLElement))return;const content=getComputedStyle(source,which).content;if(!content||['none','normal'].includes(content))return;const span=document.createElement('span');await styles(source,span,which);span.textContent=pseudoText(content,source);target.append(span);};
  if(!(source instanceof HTMLCanvasElement)&&!(source instanceof HTMLVideoElement)&&!(source instanceof HTMLTextAreaElement)){await generated('::before');for(const child of [...source.childNodes]){const value=await clone(child,resource);if(value)target.append(value);}await generated('::after');}
  return target;
 }
 await abortable(document.fonts.ready);signal.throwIfAborted();const cloned=await (typeof __MH_PERF__!=='undefined'&&__MH_PERF__?timed('dom.clone',()=>clone(element)):clone(element)) as HTMLElement|SVGElement;if(!cloned)throw new Error('Texture root cannot be excluded');
 Object.assign(cloned.style,{position:'relative',left:'0px',top:'0px',right:'auto',bottom:'auto',margin:'0px',transform:'none',width:`${width}px`,height:`${height}px`,boxSizing:'border-box'});if(computed.display==='contents')cloned.style.display='block';
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('width',String(pixelWidth));svg.setAttribute('height',String(pixelHeight));svg.setAttribute('viewBox',`${region.x} ${region.y} ${region.width} ${region.height}`);
 const definitions=document.createElementNS(svg.namespaceURI,'defs'),visited=new Set<string>();
 for(;;){const id=[...svgDependencies].find(id=>!visited.has(id));if(!id)break;visited.add(id);const original=definition(id);if(original){const clonedDefinition=await clone(original,true);if(clonedDefinition)definitions.append(clonedDefinition);}}if(definitions.childNodes.length)svg.append(definitions);
 const rules:string[]=[];
 const fontRules=async(sheet:CSSStyleSheet)=>{let css:CSSRuleList;try{css=sheet.cssRules;}catch{return;}await visitRules(css,sheet.href??document.baseURI);};
 const visitRules=async(ruleset:CSSRuleList,base:string)=>{for(const rule of Array.from(ruleset)){
  if(rule instanceof CSSFontFaceRule){const family=rule.style.getPropertyValue('font-family').trim().replace(/^['"]|['"]$/g,'');if([...families].some(value=>value.toLowerCase()===family.toLowerCase()))rules.push(`@font-face{${await urls(rule.style.cssText,base)}font-display:block;}`);}
  else if(rule instanceof CSSImportRule&&rule.styleSheet)await fontRules(rule.styleSheet);
  else if(rule instanceof CSSMediaRule){if(matchMedia(rule.conditionText).matches)await visitRules(rule.cssRules,base);}
  else if(rule instanceof CSSSupportsRule){if(CSS.supports(rule.conditionText))await visitRules(rule.cssRules,base);}
  else if('cssRules' in rule)await visitRules((rule as CSSGroupingRule).cssRules,base);
 }};
 // CSS-connected font faces are represented in FontFaceSet, including faces
 // not loaded yet. With no faces at all there are no web-font rules to embed.
 // Keep the full live-rule path when fonts exist (no family-name heuristics).
 if(document.fonts.size!==0)for(const sheet of Array.from(document.styleSheets))await fontRules(sheet);
 const css=(preparedFontCss??(context.fontCss?await abortable(context.fontCss([...families])):''))+'\n'+rules.join('\n');if(css){const style=document.createElementNS(svg.namespaceURI,'style');style.textContent=css;svg.append(style);}
 const foreign=document.createElementNS(svg.namespaceURI,'foreignObject');foreign.setAttribute('width',String(width));foreign.setAttribute('height',String(height));foreign.setAttribute('overflow','visible');foreign.append(cloned);svg.append(foreign);
 const image=new Image(),canvas=document.createElement('canvas');canvas.width=pixelWidth;canvas.height=pixelHeight;let abort:()=>void=()=>{};
 try{
  const serializeMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;
  signal.throwIfAborted();const serialized=new XMLSerializer().serializeToString(svg);
  const cached=context.cache?.raster(earlyKey??serialized,canvas)??false;
  if(!cached)image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(serialized);
  if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(serializeMetric,'dom.serialize');
  const decode=()=>Promise.race([image.decode(),new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]);
  if(!cached)await (typeof __MH_PERF__!=='undefined'&&__MH_PERF__?timed('dom.svg-decode',decode):decode());signal.throwIfAborted();
  const drawMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;
  const draw=canvas.getContext('2d');if(!draw)throw new Error('Texture canvas unavailable');if(!cached){assertReadableImage(image);draw.drawImage(image,0,0,pixelWidth,pixelHeight);if(!signal.aborted&&(context.isCurrent?.()??true))context.cache?.storeRaster(earlyKey??serialized,canvas);}if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(drawMetric,'dom.draw-readback');
  return Object.freeze({version:context.version,source:canvas,width:region.width,height:region.height,pixelWidth,pixelHeight,pixelRatio:ratio,time:context.time,colorSpace:'srgb',origin:Object.freeze({x:region.x,y:region.y})});
 }catch(error){canvas.width=canvas.height=0;throw error;}finally{signal.removeEventListener('abort',abort);image.onload=image.onerror=null;image.src='';}
}
