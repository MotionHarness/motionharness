import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {localizeMessage} from '@motionharness/core/i18n';
import {sample,scanErrorMessages} from './error-i18n-scan.mjs';
import {WORKER_MESSAGES_ZH,chineseMessage} from '../release/software-update.mjs';

const root=resolve(fileURLToPath(new URL('../../..',import.meta.url)));
const scope=JSON.parse(readFileSync(new URL('./fixtures/error-i18n-scope.json',import.meta.url),'utf8')) as {terminalOnly:string[];messages:Record<string,string>};
const terminalOnly=scope.terminalOnly.map(pattern=>new RegExp(pattern));

it('gives every error a UI can show a Chinese translation',()=>{
 const missing=new Map<string,string>();
 for(const {file,line,text} of scanErrorMessages(root)){
  if(terminalOnly.some(pattern=>pattern.test(file))||Object.hasOwn(scope.messages,text))continue;
  const english=sample(text);
  if(localizeMessage(english,'zh-CN')===english&&!missing.has(text))missing.set(text,`${file}:${line}`);
 }
 // Add the Chinese source to packages/core/src/i18n/host-errors.ts, or explain an exception in the scope file.
 expect([...missing].map(([text,at])=>`${at}  ${text}`)).toEqual([]);
});

it('keeps the update worker Chinese text identical to the shared catalog',()=>{
 for(const english of Object.keys(WORKER_MESSAGES_ZH)){
  expect(chineseMessage(sample(english)),english).toBe(localizeMessage(sample(english),'zh-CN'));
 }
 expect(chineseMessage('Activate all open Studio tabs before updating, or close tabs that are no longer needed')).toBe('更新前请先切换到每个打开的 Studio 标签页，或关闭不再需要的标签页');
});
