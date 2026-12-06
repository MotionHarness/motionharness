import { cp, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

export async function releaseNoticeFiles(root) {
  const files = ['LICENSE'];
  for (const name of ['NOTICE', 'THIRD_PARTY_NOTICES.md']) {
    try {
      if (!(await stat(join(root, name))).isFile()) throw new Error(`Release notice is not a file: ${name}`);
      files.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return files;
}

/** Collect Rust crate license/notice files; synthesize LICENSE-METADATA.txt when an upstream crate archive omits them. */
export async function collectRustCrateNotices(packages, destinationRoot) {
  const seen = new Set();
  const recorded = [];
  for (const pkg of packages) {
    if (!pkg.source) continue;
    const id = `${pkg.name}-${pkg.version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    recorded.push({ name: pkg.name, version: pkg.version, license: pkg.license ?? null, repository: pkg.repository ?? null });
    const folder = dirname(pkg.manifest_path);
    const target = join(destinationRoot, id);
    await mkdir(target, { recursive: true });
    let copied = 0;
    for (const file of await readdir(folder)) {
      if (/^(?:license|copying|notice)/i.test(file)) {
        await cp(join(folder, file), join(target, file), { recursive: true });
        copied++;
      }
    }
    if (pkg.license_file) {
      const declared = resolve(folder, pkg.license_file);
      const declaredName = basename(declared);
      try {
        if ((await stat(declared)).isFile() && !/^(?:license|copying|notice)/i.test(declaredName)) {
          await cp(declared, join(target, declaredName));
          copied++;
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (copied === 0) {
      const lines = [
        `Crate: ${pkg.name} ${pkg.version}`,
        `License: ${pkg.license ?? 'unspecified'}`,
        ...(Array.isArray(pkg.authors) && pkg.authors.length ? [`Authors: ${pkg.authors.join(', ')}`] : []),
        ...(pkg.repository ? [`Repository: ${pkg.repository}`] : []),
        '',
        'The upstream crates.io archive for this crate does not include a standalone',
        'root LICENSE, COPYING, or NOTICE file; license terms are declared in Cargo.toml.',
      ];
      await writeFile(join(target, 'LICENSE-METADATA.txt'), lines.join('\n') + '\n');
    }
  }
  return recorded;
}
