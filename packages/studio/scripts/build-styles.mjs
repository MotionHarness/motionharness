import {spawnSync} from 'node:child_process';
import {nodeCommand} from '../../../scripts/node-command.mjs';
import {readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
await mkdir(resolve(root,'dist'),{recursive:true});
const temporaryDirectory=resolve(root,'../../.tmp/build/studio');
await mkdir(temporaryDirectory,{recursive:true});
const temporary=resolve(temporaryDirectory,'tailwind.unscoped.css');
const invocation=nodeCommand('pnpm',['exec','tailwindcss','-i','src/styles/foundation.css','-o',temporary,'--minify']);
const result=spawnSync(invocation.program,invocation.args,{cwd:root,stdio:'inherit'});
if(result.status!==0)throw new Error('Studio CSS compilation failed');
const css=await readFile(temporary,'utf8');
const read=name=>readFile(resolve(root,`src/styles/${name}.css`),'utf8');
// Order matters at equal specificity: Tailwind utilities, tokens and textures, the
// panel layout sheets, then the shell and its surfaces, which therefore win.
const panels=['parameters','baseline','appearance','standard','curve-presets','retime-controls','compact-controls','performance','project-type-info'];
const surfaces=['shell','constructs','agent','notes','markers','timestrip','moments','export','recovery','pro-workflow','agent-hooks','detail'];
const workspace=(await read('workspace')).replaceAll('.studio-workspace-shell',':scope');
const [hubStyles,hubWordmark]=await Promise.all([
 readFile(resolve(root,'src/template-community/templates.css'),'utf8'),
 readFile(resolve(root,'branding/motion-hub-wordmark.svg')),
]);
const hubWordmarkMask=`url("data:image/svg+xml;base64,${hubWordmark.toString('base64')}")`;
const output=[
 `@scope ([data-studio-chrome]) to ([data-mh-scene]) {\n${css.replaceAll(':root,:host',':scope')}\n}`,
 `[data-studio-chrome] { --hub-wordmark-mask: ${hubWordmarkMask}; }`,
 await read('tokens'),
 await read('textures'),
 ...await Promise.all(panels.map(read)),
 `@scope ([data-studio-shell]) to ([data-mh-scene]) {\n${workspace}\n}`,
 ...await Promise.all(surfaces.map(read)),
 await read('focus'),
];
await writeFile(resolve(root,'dist/studio.css'),output.join('\n'));
const uiStyles=await readFile(new URL(import.meta.resolve('@motionharness/ui/styles.css')),'utf8');
await writeFile(resolve(root,'dist/view.css'),uiStyles+'\n'+await read('view'));
await rm(temporary);

// The CLI and the website load the same stylesheet, including the local wordmark.
await writeFile(resolve(root,'dist/template-community.css'),
 `${hubStyles}\n.hub-wordmark { --hub-wordmark-mask: ${hubWordmarkMask}; }\n`);
