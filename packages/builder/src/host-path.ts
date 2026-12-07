import { normalizePath } from 'vite';

export function importPath(path: string): string {
  return normalizePath(path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, ''));
}
