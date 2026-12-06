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
const uiErrors=scanErrorMessages(root).filter(({file,text})=>
 !terminalOnly.some(pattern=>pattern.test(file))&&!Object.hasOwn(scope.messages,text));

it('gives every scanned UI error a Chinese translation',()=>{
 const missing=new Map<string,string>();
 for(const {file,line,text} of uiErrors){
  const english=sample(text);
  if(localizeMessage(english,'zh-CN')===english&&!missing.has(text))missing.set(text,`${file}:${line}`);
 }
 // Add the Chinese source to packages/core/src/i18n/host-errors.ts, or explain an exception in the scope file.
 expect([...missing].map(([text,at])=>`${at}  ${text}`)).toEqual([]);
});

it('includes Windows ownership and device authorization errors in the UI scan',()=>{
 expect(uiErrors.filter(({file})=>file==='products/cli/src/platform/windows.rs').map(({text})=>text)).toContain(
  'MotionHarness storage must be private and owned by this user (owner is Administrators)');
 expect(uiErrors.filter(({file})=>file==='products/cli/src/auth.rs').map(({text})=>text)).toEqual(expect.arrayContaining([
  'Authorization was refused. Run mh auth login to start again.',
  'Authorization was refused. Start sign-in again in Studio.',
  'The authorization code expired. Run mh auth login to start again.',
  'Cannot reach MotionHarness. Check your network and retry; local credentials were retained.',
 ]));
});

it('translates a wrapped Windows ownership hint without changing the command',()=>{
 const path=String.raw`C:\工程\示例\.mh`;
 const command=String.raw`icacls "${path}" /setowner "WORKSTATION\Author" /T`;
 const diagnostic=`MotionHarness project state directory is owned by another user: ${path}. If you copied or moved this project, make your account its owner, then retry: ${command}`;
 const translated=localizeMessage(diagnostic,'zh-CN');
 expect(translated).toContain('属于其他用户');
 expect(translated).toContain(command);
 expect(localizeMessage(translated,'en')).toBe(diagnostic);
});

it('keeps the update worker Chinese text identical to the shared catalog',()=>{
 for(const english of Object.keys(WORKER_MESSAGES_ZH)){
  expect(chineseMessage(sample(english)),english).toBe(localizeMessage(sample(english),'zh-CN'));
 }
 expect(chineseMessage('Activate all open Studio tabs before updating, or close tabs that are no longer needed')).toBe('更新前请先切换到每个打开的 Studio 标签页，或关闭不再需要的标签页');
});
