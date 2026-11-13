import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defineFont,normalizeFontDefinitions,fontDefinitionKey} from '../dist/fonts.js';
const asset={$asset:'a'.repeat(64),kind:'font',name:'font.woff2'};
test('font declarations normalize immutable faces and validate matching/CSS identity',()=>{
 const font=defineFont({family:' Brand ',faces:[{asset},{asset,weight:900,style:'italic'}],cssVariable:'--mh-font-brand'});
 assert.equal(font.family,'Brand');assert.equal(font.faces[0].weight,400);assert.equal(font.faces[0].style,'normal');assert(Object.isFrozen(font.faces[0].asset));
 assert.equal(fontDefinitionKey(font),fontDefinitionKey({...font,faces:[...font.faces].reverse()}));
 for(const definition of [{family:'',faces:[{asset}]},{family:'Brand',faces:[]},{family:'Brand',faces:[{asset,weight:0}]},{family:'Brand',faces:[{asset,style:'bad'}]},{family:'Brand',faces:[{asset},{asset}]},{family:'Brand',faces:[{asset}],cssVariable:'--bad'},{family:'Brand',faces:[{asset:{...asset,kind:'image'}}]}])assert.throws(()=>defineFont(definition));
 assert.throws(()=>normalizeFontDefinitions([font,{...font,family:'brand'}]));assert.throws(()=>normalizeFontDefinitions([font,{...font,family:'Other'}]));
});
