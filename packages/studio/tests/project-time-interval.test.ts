import {expect,it} from 'vitest';
import {containsProjectTime,representativeTime} from '../src/studio/project-time-interval.js';

it('keeps open edges excluded even when closed edges accept rounding tolerance',()=>{
 const range={start:1,end:2,startInclusive:false};
 expect(containsProjectTime(range,1,1e-9)).toBe(false);
 expect(containsProjectTime(range,1-5e-10,1e-9)).toBe(false);
 expect(containsProjectTime(range,2+5e-10)).toBe(false);
 expect(containsProjectTime(range,2+5e-10,1e-9)).toBe(true);
 expect(containsProjectTime({...range,endInclusive:false},2,1e-9)).toBe(false);
 expect(containsProjectTime(range,representativeTime(range))).toBe(true);
 expect(representativeTime({start:1,end:1})).toBe(1);
});
