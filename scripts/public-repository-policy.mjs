import policy from './public-repository-policy.json' with { type: 'json' };
export const publicPolicy = policy;

export const repositoryUrl = `git+https://github.com/${publicPolicy.repository}.git`;
export const licenseForPackage = name => name === '@motionharness/sdk'
  ? publicPolicy.sdkLicense : publicPolicy.applicationLicense;
const within = (path, root) => path === root || path.startsWith(`${root}/`);

export function classifyPublicPath(path) {
  if (path.includes('\\') || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..'))
    throw new Error(`Invalid repository path: ${path}`);
  if (path.split('/').some(part => publicPolicy.excludedSegments.includes(part))) return 'private';
  if (publicPolicy.privateFiles.includes(path)) return 'private';
  if (publicPolicy.projectedFiles.includes(path)) return 'projected';
  if (publicPolicy.rootFiles.includes(path) || publicPolicy.docs.includes(path)
      || publicPolicy.scripts.includes(path.replace(/^scripts\//, '')) && path.startsWith('scripts/')
      || [...publicPolicy.packageRoots, ...publicPolicy.sourceRoots, ...publicPolicy.documentationRoots, ...publicPolicy.workflows].some(root => within(path, root))) return 'public';
  if (publicPolicy.privateRoots.some(root => within(path, root))) return 'private';
  throw new Error(`Unclassified repository input: ${path}. Review scripts/public-repository-policy.json first.`);
}

// A command that runs a private script file cannot work in the public repository.
export const runsPrivateScript = command => [...command.matchAll(/\bscripts\/[\w./-]+\.m?js\b/g)]
  .some(([path]) => classifyPublicPath(path) === 'private');

export function projectRootConfiguration({ manifest, workspace, turbo }) {
  const result = structuredClone(manifest);
  result.license = publicPolicy.applicationLicense;
  result.repository = { type: 'git', url: repositoryUrl };
  for (const [name, command] of Object.entries(result.scripts)) if (publicPolicy.privateCommands.includes(name) || runsPrivateScript(command)) delete result.scripts[name];
  const tasks = result.motionharnessWorkspace;
  tasks.members = tasks.members.filter(path => publicPolicy.packageRoots.includes(path));
  for (const key of ['tests', 'browser', 'capture']) tasks[key] = tasks[key].filter(item => classifyPublicPath(item.path) === 'public');
  const config = structuredClone(turbo);
  for (const name of Object.keys(config.tasks)) if (name.startsWith('@motionharness/website#')) delete config.tasks[name];
  return {
    'package.json': JSON.stringify(result, null, 2) + '\n',
    'pnpm-workspace.yaml': { ...workspace, packages: publicPolicy.packageRoots },
    'turbo.json': JSON.stringify(config, null, 2) + '\n',
  };
}

// Keep attribute rules for public paths; drop private rules with the comments directly above them.
export function projectGitAttributes(text) {
  const output = [];
  let comments = [];
  for (const line of text.split(/\r?\n/)) {
    const pattern = line.trim().split(/\s+/)[0];
    if (!pattern || pattern.startsWith('#')) { comments.push(line); continue; }
    const segments = pattern.replace(/^\//, '').split('/');
    const literal = segments.findIndex(segment => /[*?[\\]/.test(segment));
    const prefix = segments.slice(0, literal < 0 ? segments.length : literal);
    const keep = segments.length === 1 || prefix.length === 0
      || classifyPublicPath(literal < 0 ? prefix.join('/') : [...prefix, 'attribute-sample'].join('/')) !== 'private';
    if (keep) output.push(...comments, line);
    comments = [];
  }
  output.push(...comments);
  return output.join('\n');
}
