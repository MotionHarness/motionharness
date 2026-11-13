import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spring, springState, springFollow, springFollowState, inertia, inertiaState, oscillate, noise, sampleVelocity, dampedFollow } from '../dist/motion.js';
test('spring solves undamped, critical and overdamped motion with initial position and velocity',()=>{
 assert.deepEqual(springState(0,{from:3,to:9,velocity:2}),{value:3,velocity:2});
 assert(Math.abs(spring(Math.PI/10,{damping:0})-2)<1e-12);
 assert(Math.abs(spring(.2,{damping:20})-(1-3*Math.exp(-2)))<1e-12);
 for(const damping of [0,10,20,40,100]){
  const options={from:-5,to:10,velocity:3,stiffness:100,mass:1,damping},t=.37,h=1e-5;
  const state=springState(t,options),left=springState(t-h,options),right=springState(t+h,options);
  assert(Math.abs((right.value-left.value)/(2*h)-state.velocity)<1e-5);
  const acceleration=(right.velocity-left.velocity)/(2*h);
  assert(Math.abs(acceleration+damping*state.velocity+100*(state.value-10))<1e-4);
 }
 for(const damping of [20-1e-7,20+1e-7])assert(Math.abs(spring(.37,{damping})-spring(.37,{damping:20}))<1e-7);
 assert(Math.abs(spring(20,{damping:40})-1)<1e-12);
});

test('trajectory velocity uses source units per second and the declared local start',()=>{
 const source=t=>{assert(t>=2);return 7+3*(t-2);};
 assert.equal(sampleVelocity(1,source,{start:2}),0);
 assert.equal(sampleVelocity(2,source,{start:2}),0);
 assert(Math.abs(sampleVelocity(2.001,source,{start:2})-3)<1e-10);
 assert(Math.abs(sampleVelocity(3,source,{start:2})-3)<1e-10);
 assert.throws(()=>sampleVelocity(1,()=>Infinity));
 assert.throws(()=>sampleVelocity(1,t=>t,{step:0}));
});

test('damped response agrees with the analytic step response and survives arbitrary seek order',()=>{
 const source=()=>10, options={from:0,damping:3,start:2};
 assert.equal(dampedFollow(1,source,options),0);
 for(const time of [2,2.003,2.1,2.37,3,5])assert(Math.abs(dampedFollow(time,source,options)-10*(1-Math.exp(-3*(time-2))))<1e-12);
 const moving=t=>t<1?Math.sin(t*3):0, at=1.037;
 const expected=dampedFollow(at,moving,{from:0});
 for(const time of [3,.1,2.9,0,1.02])dampedFollow(time,moving,{from:0});
 assert.equal(dampedFollow(at,moving,{from:0}),expected);
 assert(Math.abs(dampedFollow(2,moving,{from:0}))<Math.abs(dampedFollow(1,moving,{from:0})));
 assert.equal(dampedFollow(10,moving,{from:4,damping:0}),4);
 assert.throws(()=>dampedFollow(1,moving,{damping:-1}));
});
test('inertia has exponential drag, a zero-friction limit and usable velocity',()=>{
 assert.equal(inertia(2,{from:3,velocity:4,friction:0}),11);
 const result=inertiaState(1,{from:3,velocity:4,friction:2});assert(Math.abs(result.value-(3+2*(1-Math.exp(-2))))<1e-12);assert(Math.abs(result.velocity-4*Math.exp(-2))<1e-12);
 assert.equal(inertia(-1,{from:3,velocity:4}),3);
});
test('spring following retains velocity and matches the analytic solution for a stationary target',()=>{
 for(const damping of [0,10,20,40])for(const time of [0,.003,.37,1.003,2]){
  const options={from:-2,velocity:3,stiffness:100,damping,mass:1};
  const actual=springFollowState(time,()=>5,options),expected=springState(time,{...options,to:5});
  assert(Math.abs(actual.value-expected.value)<1e-10);
  assert(Math.abs(actual.velocity-expected.velocity)<1e-10);
 }
});
test('a released target rebounds and settles without additional keys or a playback history',()=>{
 const source=t=>t<1?1:0,options={from:0,stiffness:64,damping:4};
 const after=Array.from({length:91},(_,i)=>springFollow(1+i/60,source,options));
 assert(after.some(value=>value<0),'the response crosses the resting position');
 assert(Math.abs(springFollow(5,source,options))<.001);
 const expected=springFollowState(1.137,source,options);
 for(const t of [5,.1,2,0,1.137])springFollowState(t,source,options);
 assert.deepEqual(springFollowState(1.137,source,options),expected);
 const h=1e-7,t=1.2,left=springFollowState(t-h,source,options),right=springFollowState(t+h,source,options);
 assert(Math.abs(left.value-right.value)<1e-5);
 assert(Math.abs(left.velocity-right.velocity)<1e-5);
 assert.deepEqual(springFollowState(1,()=>{throw Error('before start');},{start:2,from:7,velocity:3}),{value:7,velocity:3});
 assert.throws(()=>springFollow(1,source,{stiffness:0}));
});
test('oscillation and seeded noise are repeatable under arbitrary seek order with no random clock',()=>{
 assert(Math.abs(oscillate(.25,{amplitude:5,frequency:1,offset:2})-7)<1e-12);
 const random=Math.random;Math.random=()=>{throw new Error('must not use random');};
 try{const options={seed:'title',frequency:2,amplitude:4,offset:10};const value=noise(1.234,options);noise(.2,options);assert.equal(noise(1.234,options),value);assert.notEqual(noise(1.234,{...options,seed:'other'}),value);for(let i=-10;i<100;i++){const n=noise(i/17,options);assert(n>=6&&n<=14);}}finally{Math.random=random;}
 for(const call of [()=>spring(1,{mass:0}),()=>spring(1,{damping:-1}),()=>inertia(1,{friction:-1}),()=>noise(1,{frequency:-1}),()=>oscillate(NaN)])assert.throws(call);
});
