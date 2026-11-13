import { access, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { run } from './adapters/process.js';
import { assert, BridgeError } from './core/errors.js';

const systemPluginRoot = '/Library/OFX/Plugins';

/** Only directory preparation is privileged; the existing installer still owns
 * conflict checks, file publication, rollback and activation as the normal user. */
export async function prepareOfxPermissions(componentRoot: string, pluginRoot: string, directories: string[]) {
  let writable = true;
  for (const directory of new Set(directories)) {
    let current = resolve(directory);
    while (true) {
      const info = await lstat(current).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (info) {
        assert(info.isDirectory() && !info.isSymbolicLink(), 'INSTALL_CONFLICT', 'OFX 目录不能是符号链接或普通文件。', { path: current });
        try { await access(current, constants.W_OK | constants.X_OK); } catch { writable = false; }
        break;
      }
      const parent = dirname(current);
      assert(parent !== current, 'INSTALL_CONFLICT', '找不到 OFX 安装目录的父目录。');
      current = parent;
    }
    // Refuse symlink ancestors even when the leaf is already writable.
    for (let ancestor = dirname(current); ancestor !== dirname(ancestor); ancestor = dirname(ancestor)) {
      const info = await lstat(ancestor);
      assert(info.isDirectory() && !info.isSymbolicLink(), 'INSTALL_CONFLICT', 'OFX 安装路径包含符号链接。', { path: ancestor });
    }
  }
  if (writable) return { authorized: false };
  const uid = process.getuid?.(), gid = process.getgid?.();
  if (process.platform !== 'darwin' || resolve(pluginRoot) !== systemPluginRoot || !uid || gid === undefined) {
    throw new BridgeError('OFX_PERMISSION_REQUIRED', 'OFX 目录不可写，未安装或升级任何入口文件。', 'install', true,
      { path: pluginRoot }, '修复自定义 OFX 目录权限后重新运行 mh bridge davinci install；不要以 root 运行整个 CLI。');
  }
  const helper = join(componentRoot, 'resources/MotionHarnessInstall');
  const info = await lstat(helper);
  assert(info.isFile() && !info.isSymbolicLink(), 'INSTALL_CONFLICT', 'OFX 权限助手必须是经过组件校验的普通可执行文件。');
  await access(helper, constants.X_OK);
  // AppleScript only presents the OS authorization dialog. Shell arguments are
  // quoted independently; no user command or configurable target is elevated.
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const command = [helper, '--prepare-ofx', String(uid), String(gid)].map(quote).join(' ');
  const script = `with timeout of 90 seconds\n do shell script ${JSON.stringify(command)} with administrator privileges\nend timeout`;
  try {
    await run('/usr/bin/osascript', ['-e', script], { timeoutMs: 100_000, maxBytes: 16_384 });
  } catch (error) {
    throw new BridgeError('OFX_AUTHORIZATION_REQUIRED', 'OFX 系统目录授权未完成，未激活本次安装。', 'install', true,
      { cause: error instanceof Error ? error.message : String(error) },
      '重新运行 mh bridge davinci install，并在 macOS 系统授权窗口中允许；无需把密码交给 Agent。');
  }
  for (const directory of new Set(directories)) await access(directory, constants.W_OK | constants.X_OK);
  return { authorized: true };
}
