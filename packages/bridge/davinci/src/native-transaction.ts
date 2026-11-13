import { mkdir, readFile, rename, rm, lstat, open, link } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assert, BridgeError } from './core/errors.js';
import { sha256 } from './core/hash.js';

export type NativeFileState = { sha256: string; mode: number };
export type NativeChange = { path: string; bytes: string | Buffer | null; mode?: number; expectedBefore?: NativeFileState | null };
type Change = { path: string; pending?: string; backup?: string; before: NativeFileState | null; after: NativeFileState | null };
type Journal = { version: 1; token: string; activationToken?: string; changes: Change[] };
const journalPath = (root: string) => join(root, 'native-install.pending.json');
export const nativeFileState = (image: NativeFileState | null): NativeFileState | null => image ? { sha256: image.sha256, mode: image.mode } : null;
export const sameNativeFile = (a: NativeFileState | null, b: NativeFileState | null) => a?.sha256 === b?.sha256 && a?.mode === b?.mode;
export async function readNativeFile(path: string) {
  try {
    const info = await lstat(path);
    assert(info.isFile() && !info.isSymbolicLink(), 'INSTALL_CONFLICT', '入口路径已被替换，未覆盖。', { path });
    const bytes = await readFile(path);
    return { bytes, sha256: sha256(bytes), mode: info.mode & 0o777 };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
async function stage(path: string, bytes: string | Buffer, mode: number) {
  const handle = await open(path, 'wx', mode);
  try {
    await handle.writeFile(bytes);
    if (process.platform !== 'win32') await handle.chmod(mode);
    await handle.sync();
  } catch (error) { await rm(path, { force: true }); throw error; } finally { await handle.close(); }
}
async function syncParents(journal: Journal) {
  if (process.platform === 'win32') return;
  for (const path of new Set(journal.changes.map(change => dirname(change.path)))) {
    const directory = await open(path, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }
}
async function cleanup(journal: Journal) {
  for (const change of journal.changes) {
    for (const path of [change.pending, change.backup]) if (path) await rm(path, { force: true });
  }
}
async function restore(journal: Journal) {
  const conflicts: string[] = [];
  for (const change of [...journal.changes].reverse()) {
    try {
      const actual = await readNativeFile(change.path);
      if (sameNativeFile(actual, change.before)) continue;
      assert(sameNativeFile(actual, change.after), 'INSTALL_CONFLICT', '安装后入口被其他操作修改，未覆盖。');
      if (change.before) {
        assert(change.backup && sameNativeFile(await readNativeFile(change.backup), change.before), 'INSTALL_CONFLICT', '入口恢复备份不可用。');
        await rename(change.backup, change.path);
      } else await rm(change.path, { force: true });
    } catch { conflicts.push(change.path); }
  }
  assert(conflicts.length === 0, 'INSTALL_RECOVERY_REQUIRED', '安装未完成，部分入口不能自动恢复；原始备份已保留，请修复权限后重新安装。', { paths: conflicts });
  await syncParents(journal);
}

/** Called only under the CLI's exclusive installation lease. The activation
 * record decides whether a previous interrupted publication is kept or undone. */
export async function finishNativeInstall(configRoot: string, commit?: boolean) {
  let journal: Journal;
  try { journal = JSON.parse(await readFile(journalPath(configRoot), 'utf8')) as Journal; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { recovered: false }; throw error; }
  assert(journal.version === 1 && /^[0-9a-f-]{36}$/.test(journal.token) && Array.isArray(journal.changes), 'INSTALL_RECOVERY_REQUIRED', '入口安装恢复记录不完整。');
  for (const [index, change] of journal.changes.entries()) {
    const base = join(dirname(change.path), `.hotion-install-${journal.token}-${index}`);
    assert((!change.pending || change.pending === `${base}.next`) && (!change.backup || change.backup === `${base}.previous`),
      'INSTALL_RECOVERY_REQUIRED', '入口安装备份位置与记录不符。');
  }
  if (commit === undefined) {
    const active = await readFile(join(configRoot, 'installation.json'), 'utf8').then(JSON.parse).catch(error => {
      if (error.code !== 'ENOENT') throw error; return null;
    });
    commit = Boolean(journal.activationToken && active?.nativeTransactionToken === journal.activationToken);
  }
  if (!commit) await restore(journal);
  await cleanup(journal);
  await rm(journalPath(configRoot));
  return { recovered: true, committed: commit };
}

/** Prepare every new file and recovery copy before replacing any entry. A
 * failed write restores old files only while they still match this operation. */
export async function publishNativeFiles(configRoot: string, files: NativeChange[], activationToken?: string) {
  assert(!activationToken || /^[0-9a-f-]{36}$/.test(activationToken), 'INVALID_REQUEST', '组件安装身份无效。');
  assert(new Set(files.map(file => file.path)).size === files.length, 'INSTALL_CONFLICT', '入口安装路径重复。');
  const journal: Journal = { version: 1, token: randomUUID(), activationToken, changes: [] };
  let recorded = false;
  const stagedJournal = join(configRoot, `.native-install-${journal.token}.writing`);
  try {
    for (const [index, file] of files.entries()) {
      await mkdir(dirname(file.path), { recursive: true });
      const before = await readNativeFile(file.path), mode = file.mode ?? 0o600;
      if (file.expectedBefore !== undefined) assert(sameNativeFile(before, file.expectedBefore), 'INSTALL_CONFLICT', '入口在核对后发生变化，未覆盖。', { path: file.path });
      const base = join(dirname(file.path), `.hotion-install-${journal.token}-${index}`);
      const change: Change = { path: file.path, before: nativeFileState(before),
        after: file.bytes === null ? null : { sha256: sha256(file.bytes), mode } };
      journal.changes.push(change);
      if (before) { const backup = `${base}.previous`; await stage(backup, before.bytes, before.mode); change.backup = backup; }
      if (file.bytes !== null) { const pending = `${base}.next`; await stage(pending, file.bytes, mode); change.pending = pending; }
    }
    // A private, durable journal also covers process loss between file writes
    // and the CLI activation record. A subsequent repair reconciles it first.
    await mkdir(configRoot, { recursive: true });
    await stage(stagedJournal, JSON.stringify(journal), 0o600);
    // Publish only a complete journal. link is atomic and exclusive, so an
    // interrupted preparation cannot create a truncated recovery record.
    await link(stagedJournal, journalPath(configRoot)); recorded = true;
    const directory = await open(configRoot, 'r');
    try { if (process.platform !== 'win32') await directory.sync(); } finally { await directory.close(); }
    await rm(stagedJournal);
    for (const change of journal.changes) {
      assert(sameNativeFile(await readNativeFile(change.path), change.before), 'INSTALL_CONFLICT', '准备安装后入口发生变化，未覆盖。', { path: change.path });
      if (change.pending) await rename(change.pending, change.path);
      else await rm(change.path, { force: true });
    }
    await syncParents(journal);
    if (!activationToken) await finishNativeInstall(configRoot, true);
    return { pendingActivation: Boolean(activationToken) };
  } catch (error) {
    if (recorded) {
      try { await finishNativeInstall(configRoot, false); }
      catch (recoveryError) { throw new BridgeError('INSTALL_RECOVERY_REQUIRED', '安装失败且入口恢复尚未完成；原始备份已保留，请修复权限后重新安装。', 'install', false, { cause: String(error), recovery: String(recoveryError) }, '修复目录权限后运行 mh bridge davinci install。'); }
    } else await cleanup(journal);
    throw error;
  } finally { await rm(stagedJournal, { force: true }); }
}
