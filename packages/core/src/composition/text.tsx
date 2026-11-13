import {createElement, type CSSProperties} from 'react';
import {Layer, basicTransformValue, type AssetReference, type ComponentDefinition, type CompositionSchema} from '@motionharness/sdk';
import * as authoringHost from '@motionharness/sdk/host';

/** Canvas text is a normal React layer; preview and export share this renderer. */
function CanvasText(values: Record<string, unknown>) {
  const runtime = authoringHost.useAuthoringRuntime();
  const font = values.font as AssetReference<'font'> | null;
  const fontFamily = font ? runtime?.resources?.fontFamily(font) : 'sans-serif';
  if (font && !fontFamily) throw new Error('Text font requires prepared resources');
  return createElement(Layer, {
    value: basicTransformValue(values), bindings: 'parameters',
    style: {
      position:'absolute',left:0,top:0,pointerEvents:'auto',
      fontFamily,fontSize:values.fontSize as number,fontWeight:values.fontWeight as CSSProperties['fontWeight'],
      fontStyle:values.fontStyle as CSSProperties['fontStyle'],color:values.color as string,
      textAlign:values.textAlign as CSSProperties['textAlign'],lineHeight:values.lineHeight as number,
      letterSpacing:values.letterSpacing as number,whiteSpace:'pre-wrap',overflowWrap:'anywhere',
      minHeight:'1em',
    },
    children:values.text as string,
  });
}

// Projects retain their locked SDK. Probe the optional host export without a
// named import so an older platform module still loads existing compositions.
const contract = Reflect.get(authoringHost,'textContract') as (()=>CompositionSchema['components'][string]) | undefined;
export const canvasTextDefinition = typeof contract==='function' ? Object.assign(CanvasText, {
  definition: {id:'mh.text', parameters:contract().parameters},
}) as ComponentDefinition<any> : undefined;
