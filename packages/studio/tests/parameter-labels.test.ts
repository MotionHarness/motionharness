import {expect,it} from 'vitest';
import type {ParameterSchema} from '@motionharness/sdk';
import {parameterPresentation} from '../src/lib/parameter-labels.js';
it('uses opt-in labels without rewriting author content, option values or source metadata',()=>{
 const parameter:ParameterSchema={kind:'select',label:'类型',labelTranslations:{en:'Type'},default:'rectangle',options:[{label:'矩形',labelTranslations:{en:'Rectangle'},value:'rectangle'},{label:'作者原文',value:'custom'}]};
 const original=structuredClone(parameter);const displayed=parameterPresentation(parameter,'en');
 expect(displayed.label).toBe('Type');expect(displayed.options).toEqual([{label:'Rectangle',labelTranslations:{en:'Rectangle'},value:'rectangle'},{label:'作者原文',value:'custom'}]);
 expect(displayed.default).toBe('rectangle');expect(parameter).toEqual(original);
 expect(parameterPresentation(parameter,'zh-CN').label).toBe('类型');
 expect(parameterPresentation({kind:'text',label:'颜色',default:'文字'},'en')).toEqual({kind:'text',label:'颜色',default:'文字'});
});
it('localizes declared table columns while keeping their stable keys and defaults',()=>{
 const value:ParameterSchema={kind:'table',label:'Data',columns:{title:{kind:'text',label:'标题',labelTranslations:{en:'Title'},default:'标题'}},identity:'title'};
 const result=parameterPresentation(value,'en');expect(result.columns?.title.label).toBe('Title');expect(result.columns?.title.default).toBe('标题');expect(result.identity).toBe('title');expect(value.columns?.title.label).toBe('标题');
});
