import type {CompositionSchema} from './authoring-types.js';
import {basicTransformParameters} from './basic-properties.js';

/** @internal Host-owned canvas text, using ordinary editable parameters. */
export const TEXT_COMPONENT_ID = 'mh.text';
export function textContract(): CompositionSchema['components'][string] {
  const transforms = Object.fromEntries(Object.entries(basicTransformParameters()).map(([name, field]) => [name, {
    kind:'number' as const,label:field.label,labelTranslations:field.labelTranslations,default:field.default!,
    basicProperty:field.basicProperty,animatable:true,...(field.min!==undefined?{min:field.min}:{}),...(field.max!==undefined?{max:field.max}:{}),
  }]));
  return {parameters: {
    text: {kind:'text',label:'文字内容',labelTranslations:{en:'Text content'},default:'文本',multiline:true},
    font: {kind:'asset',label:'字体',labelTranslations:{en:'Font'},accept:'font',default:null,optional:true},
    fontSize: {kind:'number',label:'字号',labelTranslations:{en:'Font size'},default:48,min:1,animatable:true},
    color: {kind:'color',label:'文字颜色',labelTranslations:{en:'Text color'},default:'#ffffff',animatable:true},
    fontWeight: {kind:'select',label:'字重',labelTranslations:{en:'Font weight'},default:'400',options:[{label:'常规',labelTranslations:{en:'Regular'},value:'400'},{label:'粗体',labelTranslations:{en:'Bold'},value:'700'}]},
    fontStyle: {kind:'select',label:'字体样式',labelTranslations:{en:'Font style'},default:'normal',options:[{label:'常规',labelTranslations:{en:'Regular'},value:'normal'},{label:'斜体',labelTranslations:{en:'Italic'},value:'italic'}]},
    textAlign: {kind:'select',label:'文本对齐',labelTranslations:{en:'Text alignment'},default:'left',options:[{label:'左对齐',labelTranslations:{en:'Left'},value:'left'},{label:'居中',labelTranslations:{en:'Center'},value:'center'},{label:'右对齐',labelTranslations:{en:'Right'},value:'right'}]},
    lineHeight: {kind:'number',label:'行高倍数',labelTranslations:{en:'Line height'},default:1.2,min:0.1,animatable:true},
    letterSpacing: {kind:'number',label:'字间距',labelTranslations:{en:'Letter spacing'},default:0,animatable:true},
    ...transforms,
    width: {kind:'number',label:'文本框宽度',labelTranslations:{en:'Text box width'},default:480,min:1,basicProperty:'width',animatable:true},
  }};
}
