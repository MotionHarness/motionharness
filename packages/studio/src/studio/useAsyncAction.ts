import {useState} from 'react';

/** execute preserves rejection for value editors; run handles button actions. */
export function useAsyncAction() {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const execute = async (action:()=>Promise<unknown>):Promise<void> => {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(String(cause)); throw cause; }
    finally { setBusy(false); }
  };
  const run = async (action:()=>Promise<unknown>):Promise<void> => {
    try { await execute(action); } catch { /* Error is displayed by the caller. */ }
  };
  return {busy,error,setError,execute,run};
}
