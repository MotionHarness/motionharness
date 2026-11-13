import { normalizePath } from 'vite';

/** Win32 extended paths remain host details, never JavaScript import syntax. */
export function importPath(path: string): string {
  return normalizePath(path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, ''));
}
