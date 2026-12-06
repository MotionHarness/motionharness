import assert from 'node:assert/strict';
import { test } from 'node:test';
import { counterValue, formatCounter } from '../dist/counter.js';
test('counter formatting handles signed rounding, grouping, decimal ties and extreme magnitudes',()=>{
 assert.equal(formatCounter(-1234.565,{decimals:2,prefix:'$',suffix:' USD'}),'-$1,234.57 USD');
 assert.equal(formatCounter(1.005,{decimals:2}),'1.01');assert.equal(formatCounter(-1.005,{decimals:2}),'-1.01');
 assert.equal(formatCounter(-1.001,{decimals:2,rounding:'floor'}),'-1.01');assert.equal(formatCounter(-1.009,{decimals:2,rounding:'ceil'}),'-1.00');
 assert.equal(formatCounter(1.001,{decimals:2,rounding:'ceil'}),'1.01');assert.equal(formatCounter(1.009,{decimals:2,rounding:'floor'}),'1.00');
 assert.equal(formatCounter(-.001,{decimals:2}),'0.00');assert.equal(formatCounter(-0),'0');
 assert.equal(formatCounter(1e21,{useGrouping:false,decimals:2}),'1000000000000000000000.00');
 assert.equal(formatCounter(Number.MIN_VALUE,{decimals:20,rounding:'ceil'}),'0.00000000000000000001');
 assert(!formatCounter(Number.MAX_VALUE,{decimals:20}).includes('e'));
 assert.equal(formatCounter(999.999,{decimals:2}),'1,000.00');
 for(const options of [{decimals:-1},{decimals:21},{decimals:.5},{rounding:'unknown'}])assert.throws(()=>formatCounter(1,options));
 assert.throws(()=>formatCounter(Infinity));
});
test('counter motion is clamped in MotionHarness seconds and uses standard easing under reverse seeks',()=>{
 const options={from:100,to:-100,start:1,duration:2};
 assert.equal(counterValue(0,options),100);assert.equal(counterValue(2,options),0);assert.equal(counterValue(4,options),-100);assert.equal(counterValue(1.5,options),50);
 assert.equal(counterValue(.5,{from:0,to:100,duration:1,easing:'quad-in'}),25);
 assert.equal(counterValue(.5,{from:-1e308,to:1e308,duration:1}),0);
 assert.throws(()=>counterValue(0,{...options,duration:0}));
});
