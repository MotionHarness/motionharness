// @vitest-environment jsdom
import {act,cleanup,renderHook} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {useAsyncAction} from '../src/studio/useAsyncAction.js';
afterEach(cleanup);

it('propagates editor failures, handles button failures and clears errors on retry',async()=>{
 const {result}=renderHook(useAsyncAction);
 const fail=async()=>{throw new Error('Commit rejected');};
 await act(async()=>{await expect(result.current.execute(fail)).rejects.toThrow('Commit rejected');});
 expect(result.current.busy).toBe(false);
 expect(result.current.error).toContain('Commit rejected');
 await act(async()=>{await expect(result.current.run(fail)).resolves.toBeUndefined();});
 let finish!:()=>void;
 const pending=new Promise<void>(resolve=>{finish=resolve;});
 let action!:Promise<void>;
 act(()=>{action=result.current.execute(()=>pending);});
 expect(result.current.busy).toBe(true);
 expect(result.current.error).toBe('');
 await act(async()=>{finish();await action;});
 expect(result.current.busy).toBe(false);
});
