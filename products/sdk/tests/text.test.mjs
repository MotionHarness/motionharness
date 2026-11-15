import assert from 'node:assert/strict';
import { test } from 'node:test';
import { segmentText, revealText, textReveal } from '../dist/text.js';
test('reveal preserves graphemes, whitespace and explicit lines without splitting emoji or accents',()=>{
 const text='中👩🏽‍💻e\u0301';assert.deepEqual(segmentText(text),['中','👩🏽‍💻','e\u0301']);
 assert.equal(revealText(text,2/3),'中👩🏽‍💻');
 assert.equal(revealText('Hello  world!',.5,'whitespace-token'),'Hello  ');
 assert.equal(revealText('第一行\r\n\r\n第三行',2/3,'newline'),'第一行\r\n\r\n');
 for(const unit of ['character','whitespace-token','newline'])for(const content of ['',text,'  first\nsecond\n','a\rb\r\n']){assert.equal(revealText(content,1,unit),content);assert.equal(revealText(content,0,unit),'');}
 assert.equal(revealText('abc',2),'abc');assert.equal(revealText('abc',-1),'');
 assert.throws(()=>revealText('abc',NaN));assert.throws(()=>segmentText('abc','unknown'));
});
test('cursor and revealed text depend only on MotionHarness time and supplied progress under arbitrary seeks',()=>{
 const options={text:'ABCD',progress:.5,cursor:{text:'▌',blinkRate:2}};
 assert.deepEqual(textReveal(0,options),{text:'AB',cursorText:'▌',cursorVisible:true});
 assert.equal(textReveal(.3,{...options,cursor:{blinkRate:5}}).cursorVisible,false);
 assert.equal(textReveal(.25,options).cursorVisible,false);assert.equal(textReveal(.5,options).cursorVisible,true);
 textReveal(100,options);assert.equal(textReveal(.25,options).cursorVisible,false);
 assert.equal(textReveal(10,{...options,cursor:false}).cursorVisible,false);
 assert.equal(textReveal(10,{...options,cursor:{blinkRate:0}}).cursorVisible,true);
 assert.throws(()=>textReveal(Infinity,options));assert.throws(()=>textReveal(1,{...options,cursor:{blinkRate:-1}}));
});
