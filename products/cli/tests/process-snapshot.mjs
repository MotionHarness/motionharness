import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export async function processSnapshot() {
  if (process.platform === 'win32') {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine,@{Name='Started';Expression={if($_.CreationDate){$_.CreationDate.ToUniversalTime().Ticks.ToString()}else{'0'}}} | ConvertTo-Json -Compress"], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    return [].concat(JSON.parse(stdout)).map(row => ({ pid: row.ProcessId, parent: row.ParentProcessId, command: row.CommandLine ?? '', started: row.Started }));
  }
  const { stdout } = await exec('/bin/ps', ['-axo', 'pid=,ppid=,command=']);
  return stdout.trim().split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match ? [{ pid: +match[1], parent: +match[2], command: match[3], started: '0' }] : [];
  });
}

export function descendants(rows, pid) {
  const owner = rows.find(row => row.pid === pid);
  if (!owner) return [];
  const parents = new Map([[pid, BigInt(owner.started)]]), result = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const row of rows) {
      if (parents.has(row.parent) && !parents.has(row.pid) && BigInt(row.started) >= parents.get(row.parent)) {
        parents.set(row.pid, BigInt(row.started)); result.push(row); changed = true;
      }
    }
  }
  return result;
}

export const sameProcess = (left, right) => left.pid === right.pid && left.started === right.started;
