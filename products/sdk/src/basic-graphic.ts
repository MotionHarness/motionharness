import {basicTransformParameters,basicSizeParameters,basicTransformValue,type BasicTransformValue} from './basic-properties.js';
import { EffectStack } from './effect-stack.js';
import { createElement } from 'react';
import { defineComponent, field } from './authoring.js';
import { textReveal } from './text.js';
import { formatCounter } from './counter.js';
import { Layer, useTime, useFont } from './authoring-runtime.js';
import type { AssetReference, InferParameters } from './authoring-types.js';
import { isAssetReference } from './authoring-values.js';

/** Ordinary React component with an explicit editable geometry contract. */
const graphicParameters = {
    effects: field.effects({label:'效果',labelTranslations:{en:'Effects'},initial:[]}),
    kind: field.select({label:'类型',labelTranslations:{en:'Type'},default:'rectangle',options:[{label:'文字',labelTranslations:{en:'Text'},value:'text'},{label:'矩形',labelTranslations:{en:'Rectangle'},value:'rectangle'},{label:'椭圆',labelTranslations:{en:'Ellipse'},value:'ellipse'}] as const}),
    color: field.color({label:'颜色',labelTranslations:{en:'Color'},default:'#60a5fa',animatable:true}),
    text: field.text({visibleWhen:{kind:['text']},label:'文字',labelTranslations:{en:'Text'},default:'文字'}),
    textSource: field.select({visibleWhen:{kind:['text']},label:'文字来源',labelTranslations:{en:'Text source'},default:'text',options:[{label:'文字',labelTranslations:{en:'Text'},value:'text'},{label:'数字计数',labelTranslations:{en:'Counter'},value:'counter'}] as const}),
    counter: field.number({visibleWhen:{kind:['text'],textSource:['counter']},label:'计数值',labelTranslations:{en:'Counter value'},default:0,animatable:true}),
    decimals: field.number({visibleWhen:{kind:['text'],textSource:['counter']},label:'小数位数',labelTranslations:{en:'Decimal places'},default:0,min:0,max:20}),
    grouping: field.boolean({visibleWhen:{kind:['text'],textSource:['counter']},label:'千位分隔',labelTranslations:{en:'Thousands separator'},default:true}),
    prefix: field.text({visibleWhen:{kind:['text'],textSource:['counter']},label:'数字前缀',labelTranslations:{en:'Number prefix'},default:''}),
    suffix: field.text({visibleWhen:{kind:['text'],textSource:['counter']},label:'数字后缀',labelTranslations:{en:'Number suffix'},default:''}),
    revealEnabled: field.boolean({visibleWhen:{kind:['text']},label:'打字机',labelTranslations:{en:'Typewriter'},default:false}),
    reveal: field.number({visibleWhen:{kind:['text'],revealEnabled:[true]},label:'显示进度',labelTranslations:{en:'Reveal progress'},default:1,min:0,max:1,animatable:true}),
    revealUnit: field.select({visibleWhen:{kind:['text'],revealEnabled:[true]},label:'显示单位',labelTranslations:{en:'Reveal unit'},default:'character',options:[{label:'字符',labelTranslations:{en:'Character'},value:'character'},{label:'单词',labelTranslations:{en:'Word'},value:'whitespace-token'},{label:'行',labelTranslations:{en:'Line'},value:'newline'}] as const}),
    cursor: field.boolean({visibleWhen:{kind:['text'],revealEnabled:[true]},label:'显示光标',labelTranslations:{en:'Show cursor'},default:false}),
    cursorText: field.text({visibleWhen:{kind:['text'],revealEnabled:[true],cursor:[true]},label:'光标字符',labelTranslations:{en:'Cursor character'},default:'|'}),
    blinkRate: field.number({visibleWhen:{kind:['text'],revealEnabled:[true],cursor:[true]},label:'光标闪烁频率',labelTranslations:{en:'Cursor blink rate'},default:1,min:0}),
    fontSize: field.number({visibleWhen:{kind:['text']},label:'字号',labelTranslations:{en:'Font size'},default:48,min:1,animatable:true}),
    fontWeight: field.select({visibleWhen:{kind:['text']},label:'字重',labelTranslations:{en:'Font weight'},default:'normal',options:[{label:'常规',labelTranslations:{en:'Normal'},value:'normal'},{label:'粗体',labelTranslations:{en:'Bold'},value:'bold'}] as const}),
    lineHeight: field.number({visibleWhen:{kind:['text']},label:'行高',labelTranslations:{en:'Line height'},default:1.2,min:0.01,animatable:true}),
    verticalAlign: field.select({visibleWhen:{kind:['text']},label:'垂直对齐',labelTranslations:{en:'Vertical alignment'},default:'center',options:[{label:'顶部',labelTranslations:{en:'Top'},value:'top'},{label:'居中',labelTranslations:{en:'Center'},value:'center'},{label:'底部',labelTranslations:{en:'Bottom'},value:'bottom'}] as const}),
    stroke: field.color({visibleWhen:{kind:['rectangle','ellipse']},label:'描边颜色',labelTranslations:{en:'Stroke color'},default:'#000000',animatable:true}),
    strokeWidth: field.number({visibleWhen:{kind:['rectangle','ellipse']},label:'描边宽度',labelTranslations:{en:'Stroke width'},default:0,min:0,animatable:true}),
    align: field.select({visibleWhen:{kind:['text']},label:'对齐',labelTranslations:{en:'Alignment'},default:'center',options:[{label:'左',labelTranslations:{en:'Left'},value:'left'},{label:'居中',labelTranslations:{en:'Center'},value:'center'},{label:'右',labelTranslations:{en:'Right'},value:'right'}] as const}),
    radius: field.number({visibleWhen:{kind:['rectangle','ellipse']},label:'圆角',labelTranslations:{en:'Corner radius'},default:0,min:0,animatable:true}),
  };

/** Shared creation defaults for Studio and Agent-authored lists. */
export const basicGraphicPresets = {
  text: {label:'文字',values:{kind:'text' as const}},
  rectangle: {label:'矩形',values:{kind:'rectangle' as const}},
  ellipse: {label:'椭圆',values:{kind:'ellipse' as const}},
};

function RevealedText({text,progress,unit,cursor,cursorText,blinkRate}:{text:string;progress:number;unit:'character'|'whitespace-token'|'newline';cursor:boolean;cursorText:string;blinkRate:number}) {
  const state=textReveal(useTime(),{text,progress,unit,cursor:cursor?{text:cursorText,blinkRate}:false});
  return createElement('span',null,state.text,state.cursorVisible?createElement('span',{'aria-hidden':true},state.cursorText):null);
}

function GraphicContent({effects,kind,color,text,textSource,counter,decimals,grouping,prefix,suffix,revealEnabled,reveal,revealUnit,cursor,cursorText,blinkRate,fontSize,fontWeight,align,verticalAlign,lineHeight,stroke,strokeWidth,radius,fontFamily='sans-serif',basic,letterSpacing=0}: InferParameters<typeof graphicParameters> & {fontFamily?:string;basic:BasicTransformValue;letterSpacing?:number}) {
    const content=textSource==='counter'?formatCounter(counter,{decimals,useGrouping:grouping,prefix,suffix}):text;
    const style = kind==='text'
      ? {color,fontSize,fontWeight,textAlign:align,whiteSpace:'pre-wrap' as const,overflowWrap:'anywhere' as const,fontFamily,lineHeight,letterSpacing,display:'flex',alignItems:verticalAlign==='top'?'flex-start':verticalAlign==='bottom'?'flex-end':'center',justifyContent:align==='left'?'flex-start':align==='right'?'flex-end':'center'}
      : {background:color,borderRadius:kind==='ellipse'?'50%':radius,border:`${strokeWidth}px solid ${stroke}`};
    const body=createElement('div',{style:{...style,width:'100%',height:'100%',boxSizing:'border-box'}},kind==='text'?(revealEnabled?createElement(RevealedText,{text:content,progress:reveal,unit:revealUnit,cursor,cursorText,blinkRate}):createElement('span',null,content)):undefined);
    const children=createElement(EffectStack,{effects,width:'100%',height:'100%',children:body});
    return createElement(Layer,{value:basic,bindings:'parameters',style:{position:'absolute',left:0,top:0},children});
  }

const editableGraphicParameters={...graphicParameters,...basicTransformParameters({defaults:{anchorX:0,anchorY:0}}),...basicSizeParameters(240,120),letterSpacing:field.number({label:'字距',labelTranslations:{en:'Letter spacing'},default:0,animatable:true})};
export const Graphic=defineComponent({id:'mh.graphic',parameters:editableGraphicParameters,
 component(values){return createElement(GraphicContent,{...values,basic:basicTransformValue(values)});},
});
export function defineTextComponent({id,font}:{id:string;font:AssetReference<'font'>}){
 if(!isAssetReference(font)||font.kind!=='font')throw new Error('A text component requires a font original');
 return defineComponent({id,parameters:{...editableGraphicParameters,kind:{...editableGraphicParameters.kind,default:'text' as const},font:field.asset({label:'字体',labelTranslations:{en:'Font'},accept:'font',default:font})},
 component({font,...values}){return createElement(GraphicContent,{...values,basic:basicTransformValue(values),fontFamily:useFont(font)});},});
}
