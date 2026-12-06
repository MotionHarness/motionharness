import {expect,it} from 'vitest';
import {parameterVisible} from '../src/studio/parameter-visibility.js';
it('requires every declared condition without mutating hidden values',()=>{
 const field={kind:'number' as const,label:'Count',visibleWhen:{kind:['text'],source:['counter']}},values={kind:'rectangle',source:'counter',count:42};
 expect(parameterVisible(field,values)).toBe(false);expect(values.count).toBe(42);
 expect(parameterVisible(field,{...values,kind:'text'})).toBe(true);expect(parameterVisible({...field,visibleWhen:undefined},{})).toBe(true);
});
