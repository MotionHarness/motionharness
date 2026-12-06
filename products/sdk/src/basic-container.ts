import {basicTransformParameters,basicSizeParameters,basicTransformValue} from './basic-properties.js';
import {EffectStack} from './effect-stack.js';
import {createElement} from 'react';
import {defineComponent,field} from './authoring.js';
import {Layer,Instance} from './authoring-runtime.js';
import type {ComponentDefinition,ParameterMap,InferParameters} from './authoring-types.js';

export function defineContainerComponent<S extends ParameterMap>({id,component,initialItems=[],presets}:{
  id:string;component:ComponentDefinition<S>;initialItems?:readonly Partial<InferParameters<S>>[];
  presets?:Record<string,{label:string;values:Partial<InferParameters<S>>}>;
}) {
  return defineComponent({
    id,
    parameters:{
      effects:field.effects({label:'效果',labelTranslations:{en:'Effects'},initial:[]}),
      ...basicTransformParameters({defaults:{anchorX:0,anchorY:0}}),...basicSizeParameters(640,360),
      items:field.componentList({label:'子组件',labelTranslations:{en:'Children'},component,initialItems,presets,editableTiming:true}),
      layout:field.select({label:'布局',labelTranslations:{en:'Layout'},default:'free',options:[{label:'自由布局',labelTranslations:{en:'Free'},value:'free'},{label:'固定单元格横排',labelTranslations:{en:'Row'},value:'cells-row'},{label:'固定单元格纵排',labelTranslations:{en:'Column'},value:'cells-column'},{label:'固定单元格网格',labelTranslations:{en:'Grid'},value:'cells-grid'}] as const}),
      gap:field.number({visibleWhen:{layout:['cells-row','cells-column','cells-grid']},label:'间距',labelTranslations:{en:'Gap'},default:16,min:0,animatable:true}),
      columns:field.number({visibleWhen:{layout:['cells-grid']},label:'列数',labelTranslations:{en:'Columns'},default:3,min:1}),
      cellWidth:field.number({visibleWhen:{layout:['cells-row','cells-column','cells-grid']},label:'单元宽度',labelTranslations:{en:'Cell width'},default:160,min:1,animatable:true}),
      cellHeight:field.number({visibleWhen:{layout:['cells-row','cells-column','cells-grid']},label:'单元高度',labelTranslations:{en:'Cell height'},default:100,min:1,animatable:true}),
      clip:field.boolean({label:'裁切内容',labelTranslations:{en:'Clip content'},default:false}),
    },
    component(values){
      const {effects,items,layout,gap,columns,cellWidth,cellHeight,clip}=values;
      return createElement(Layer,{value:basicTransformValue(values),bindings:"parameters",style:{position:'absolute',left:0,top:0,overflow:clip?'hidden':'visible'},children:createElement(EffectStack,{effects,width:'100%',height:'100%',children:createElement('div',{style:layout==='free'?{position:'relative',width:'100%',height:'100%'}:{position:'relative',display:layout==='cells-grid'?'grid':'flex',flexDirection:layout==='cells-column'?'column':'row',gridTemplateColumns:`repeat(${columns}, ${cellWidth}px)`,gap,width:'100%',height:'100%'},children:items.map((value,index)=>{
        const child=createElement(Instance,{value,key:value.$instance});
        if(layout==='free')return child;
        return createElement('div',{key:value.$instance,style:{position:'relative',width:cellWidth,height:cellHeight,flex:'none'}},child);

      })})})});
    },
  });
}
