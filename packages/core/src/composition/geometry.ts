import type { CompositionSchema } from '@motionharness/sdk';
import { type GeometryValue } from '@motionharness/sdk/geometry';
import { type CompositionDocument } from './document.js';
import { kernelEdit } from './edit-kernel.js';
export interface GeometryEditRequest{instanceId:string;parameter:string;operation:'set'|'resize'|'anchor'|'unit'|'aspect-lock';value?:Partial<Pick<GeometryValue,'x'|'y'|'rotation'|'scaleX'|'scaleY'>>;width?:number;height?:number;lockAspect?:boolean;fixedFraction?:{x:number;y:number};anchor?:{x:number;y:number};preserveAppearance?:boolean;unit?:GeometryValue['unit'];enabled?:boolean;time?:number;expectedRevision:number}
export function editCompositionGeometry(document:CompositionDocument,schema:CompositionSchema,request:GeometryEditRequest):CompositionDocument{
  return kernelEdit("geometry", document, schema, request);
}
