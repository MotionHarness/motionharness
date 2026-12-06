// SPDX-License-Identifier: 0BSD
// Standalone rebuild recipe: Node + a native C/C++ toolchain, CMake >=3.25,
// Ninja, Meson >=0.49 and make. No npm libraries or installed media libraries.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { dirname, join, resolve, delimiter } from 'node:path';
import { availableParallelism } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const sourceLock = JSON.parse(await readFile(join(here,'sources.json'),'utf8'));
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const exists = path => stat(path).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
const machOCpu = { 'darwin-arm64': 0x0100000c, 'darwin-x64': 0x01000007 };

async function run(program,args,{cwd,env,log}={}) {
  return new Promise((resolve,reject)=>{
    const stream=log?createWriteStream(log,{flags:'a'}):undefined;
    const child=spawn(program,args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',tail='';
    child.stdout.on('data',b=>{stdout+=b;stream?.write(b);});
    child.stderr.on('data',b=>{tail=(tail+b).slice(-16000);stream?.write(b);});
    let error;child.on('error',e=>error=e);
    child.on('close',code=>{stream?.end();if(error||code!==0)reject(error??new Error(`${program} failed (${code}); ${log??''}\n${tail}\n${stdout.slice(-8000)}`));else resolve(stdout);});
  });
}

export function assertAuditedConfiguration(text) {
  if (!/configuration:/.test(text) || /--enable-(?:nonfree|version3|libfdk-aac)(?:[=\s"']|$)/.test(text)) throw new Error('Bundled FFmpeg configuration is not the audited GPL configuration');
  for(const flag of ['--enable-gpl','--disable-nonfree','--disable-version3','--disable-autodetect','--enable-libwebp','--enable-libx264','--enable-libx265','--enable-libdav1d'])if(!text.includes(flag))throw new Error(`Missing bundled FFmpeg configuration: ${flag}`);
}

export function assertWindowsLibraries(libraries) {
  // Vfw32.lib is an import library, not a DLL name. Microsoft documents its
  // capture/codec functions in Avicap32.dll and Msvfw32.dll respectively.
  const system=new Set(['advapi32','avicap32','avrt','bcrypt','crypt32','d3d11','d3d12','dxgi','gdi32','kernel32','mf','mfplat','mfreadwrite','msvcrt','msvfw32','ntdll','ole32','oleaut32','psapi','secur32','setupapi','shell32','shlwapi','user32','userenv','winmm','ws2_32'].map(name=>`${name}.dll`));
  for(const name of libraries)if(!system.has(name.toLowerCase())&&!/^(?:api-ms-win-|ext-ms-win-)[a-z0-9-]+\.dll$/i.test(name))throw new Error(`Media binary depends on a non-system Windows DLL: ${name}`);
}

export async function auditMedia(directory,{platform=`${process.platform}-${process.arch}`}={}) {
  const manifest=JSON.parse(await readFile(join(directory,'licenses/media/build.json'),'utf8'));
  if(manifest.format!=='mh-media-build'||manifest.platform!==platform)throw new Error('Media build platform differs');
  const suffix=platform.startsWith('win32-')?'.exe':'';
  for(const name of ['ffmpeg','ffprobe']){
    const bytes=await readFile(join(directory,`media/${name}${suffix}`));
    if(sha256(bytes)!==manifest.binaries[name])throw new Error(`Bundled ${name} digest differs`);
    if(Object.hasOwn(machOCpu,platform)&&(bytes.length<8||bytes.readUInt32LE(0)!==0xfeedfacf||bytes.readUInt32LE(4)!==machOCpu[platform]))throw new Error(`Media executable is not ${platform.slice(7)} Mach-O`);
    if(platform==='win32-x64'){
      const pe=bytes.readUInt32LE(0x3c);
      if(bytes.readUInt16LE(0)!==0x5a4d||pe+26>bytes.length||bytes.readUInt32LE(pe)!==0x4550||bytes.readUInt16LE(pe+4)!==0x8664)throw new Error('Media executable is not x64 PE');
    }
  }
  for(const source of sourceLock.sources){
    if(sha256(await readFile(join(directory,'licenses/media/sources',source.archive)))!==source.sha256)throw new Error(`Corresponding source digest differs: ${source.name}`);
  }
  for(const patch of sourceLock.patches??[])if(sha256(await readFile(join(directory,'licenses/media/rebuild',patch.file)))!==patch.sha256)throw new Error('Corresponding patch digest differs');
  if(!(await readFile(join(directory,'licenses/media/rebuild/LICENSE'),'utf8')).includes('SPDX-License-Identifier: 0BSD'))throw new Error('Rebuild material license is missing');
  if(platform==='win32-x64'){
    for(const name of ['ffmpeg','ffprobe'])assertWindowsLibraries(manifest.libraries[name]);
    for(const name of ['crt','headers','winpthreads','libgcc','libstdc++']){
      const files=manifest.toolchain.runtimeNotices?.[name];
      if(!files?.length)throw new Error(`Missing Windows runtime notices: ${name}`);
      for(const file of files)if(sha256(await readFile(join(directory,'licenses/media/notices/toolchain',name,file.name)))!==file.sha256)throw new Error(`Windows runtime notice digest differs: ${name}`);
    }
  }
  assertAuditedConfiguration(manifest.configuration);
  if(!manifest.license.includes('GNU General Public License')||manifest.license.includes('Lesser General Public License'))throw new Error('FFmpeg does not report the GPL');
  return manifest;
}

export async function buildMedia({work,sourceCache=join(work,'downloads'),jobs=Math.min(8,availableParallelism())}) {
  work=resolve(work);sourceCache=resolve(sourceCache);
  const platform=`${process.platform}-${process.arch}`;
  if(!Object.hasOwn(machOCpu,platform)&&platform!=='win32-x64')throw new Error(`Unsupported media build platform: ${platform}`);
  const recipe=await readFile(import.meta.filename),lock=await readFile(join(here,'sources.json'));
  const recipeInputs=[recipe,lock,await readFile(join(here,'README.md')),await readFile(join(here,'LICENSE')),Buffer.from(platform)];
  for(const patch of sourceLock.patches??[])recipeInputs.push(await readFile(join(here,patch.file)));
  const recipeHash=sha256(Buffer.concat(recipeInputs));
  const result=join(work,'result');
  if(await exists(join(result,'media-build.json'))){
    const cached=JSON.parse(await readFile(join(result,'media-build.json'),'utf8'));
    if(cached.recipeHash===recipeHash){await auditMedia(result);return result;}
  }
  const prefix=join(work,'prefix'),src=join(work,'src'),build=join(work,'build'),logs=join(work,'logs'),tmp=join(work,'tmp');
  // A changed recipe always starts from the pinned archives. Do not silently
  // compile edits or leftover libraries from a previous source extraction.
  for(const dir of [prefix,src,build])await rm(dir,{recursive:true,force:true});
  for(const dir of [sourceCache,prefix,src,build,logs,tmp])await mkdir(dir,{recursive:true});
  const slash=p=>p.replaceAll('\\','/');
  const shellPath=p=>process.platform==='win32'?slash(p).replace(/^([a-z]):\//i,(_,drive)=>`/${drive.toLowerCase()}/`):p;
  const env={...process.env,CC:process.platform==='win32'?'gcc':'clang',CXX:process.platform==='win32'?'g++':'clang++',
    PATH:join(prefix,'bin')+delimiter+process.env.PATH,PKG_CONFIG_PATH:'',PKG_CONFIG_LIBDIR:[join(prefix,'lib/pkgconfig'),join(prefix,'share/pkgconfig')].join(delimiter),
    TMPDIR:tmp,TEMP:tmp,TMP:tmp,LC_ALL:'C',SOURCE_DATE_EPOCH:'1790985600'};
  if(process.platform==='darwin')env.MACOSX_DEPLOYMENT_TARGET='11.0';
  // Paths stay out of shipped binaries. The public configure line uses stable
  // paths; compiler-only remapping/include flags are passed via the environment.
  env.CFLAGS=`-O2 -ffile-prefix-map=${slash(work)}=mh-media-build`;
  env.CXXFLAGS=env.CFLAGS;
  env.LDFLAGS=process.platform==='win32'?'-static -static-libgcc -static-libstdc++':'';
  const execute=(program,args,name,cwd=work)=>run(program,args,{cwd,env,log:join(logs,`${name}.log`)});
  for(const source of sourceLock.sources){
    const archive=join(sourceCache,source.archive);
    if(!await exists(archive)){
      console.log(`Downloading ${source.name} ${source.version}`);
      await execute('curl',['--fail','--location','--retry','2','--output',archive+'.part',source.url],`download-${source.name}`);
      if(sha256(await readFile(archive+'.part'))!==source.sha256)throw new Error(`Downloaded source digest differs: ${source.name}`);
      await rename(archive+'.part',archive);
    }
    if(sha256(await readFile(archive))!==source.sha256)throw new Error(`Source digest differs: ${source.name}`);
    if(!await exists(join(src,source.root)))await execute('tar',[...(process.platform==='win32'?['--force-local']:[]),'-xzf',shellPath(archive),'-C',shellPath(src)],`extract-${source.name}`);
  }
  const source=name=>join(src,sourceLock.sources.find(s=>s.name===name).root);
  for(const patch of sourceLock.patches??[]){
    const file=join(here,patch.file),target=join(source(patch.source),patch.target);
    if(sha256(await readFile(file))!==patch.sha256)throw new Error('Build patch digest differs');
    const digest=sha256(await readFile(target));
    if(digest===patch.after)continue;
    if(digest!==patch.before)throw new Error(`Unexpected source before patch: ${patch.target}`);
    await execute('patch',['-p1','--forward','-i',shellPath(file)],`patch-${patch.source}`,source(patch.source));
    if(sha256(await readFile(target))!==patch.after)throw new Error('Patched source digest differs');
  }
  // Build pkgconf locally; do not resolve libraries from Homebrew or MSYS2.
  if(!await exists(join(prefix,'bin',process.platform==='win32'?'pkg-config.exe':'pkg-config'))){
    await execute('meson',['setup',join(build,'pkgconf'),source('pkgconf'),`--prefix=${prefix}`,'--libdir=lib','--buildtype=release','--default-library=static','-Dtests=disabled'],'pkgconf');
    await execute('meson',['compile','-C',join(build,'pkgconf'),'-j',String(jobs)],'pkgconf');
    await execute('meson',['install','-C',join(build,'pkgconf')],'pkgconf');
    const suffix=process.platform==='win32'?'.exe':'';
    await cp(join(prefix,`bin/pkgconf${suffix}`),join(prefix,`bin/pkg-config${suffix}`));
  }
  async function cmake(name,options,sourceDir=source(name)){
    console.log(`Building ${name}`);
    await execute('cmake',['-S',sourceDir,'-B',join(build,name),'-G','Ninja',`-DCMAKE_INSTALL_PREFIX=${prefix}`,`-DCMAKE_PREFIX_PATH=${prefix}`,'-DCMAKE_INSTALL_LIBDIR=lib','-DCMAKE_BUILD_TYPE=Release','-DBUILD_SHARED_LIBS=OFF','-DCMAKE_POSITION_INDEPENDENT_CODE=ON',...(process.platform==='darwin'?['-DCMAKE_OSX_DEPLOYMENT_TARGET=11.0']:[]),...options],name);
    await execute('cmake',['--build',join(build,name),'--parallel',String(jobs)],name);
    await execute('cmake',['--install',join(build,name)],name);
  }
  await cmake('zlib',['-DZLIB_BUILD_EXAMPLES=OFF']);
  // zlib 1.3.1 installs both targets. Keep only its static library in the prefix.
  for(const dir of ['bin','lib'])for(const file of await readdir(join(prefix,dir)))if(/\.(?:dylib|dll)(?:\.|$)|\.dll\.a$/.test(file))await rm(join(prefix,dir,file));
  if(process.platform==='win32'&&await exists(join(prefix,'lib/libzlibstatic.a')))await cp(join(prefix,'lib/libzlibstatic.a'),join(prefix,'lib/libz.a'));
  await cmake('webp',['-DWEBP_LINK_STATIC=ON',...['ANIM_UTILS','CWEBP','DWEBP','GIF2WEBP','IMG2WEBP','VWEBP','WEBPINFO','WEBPMUX','EXTRAS'].map(x=>`-DWEBP_BUILD_${x}=OFF`)]);
  console.log('Building x264');
  const x264build=join(build,'x264');await mkdir(x264build,{recursive:true});
  await execute('bash',[shellPath(join(source('x264'),'configure')),`--prefix=${shellPath(prefix)}`,'--enable-static','--disable-cli','--disable-opencl','--disable-avs','--disable-swscale','--disable-lavf','--disable-ffms','--disable-gpac','--disable-lsmash','--enable-pic','--bit-depth=8'],'x264-configure',x264build);
  await execute('make',['-j',String(jobs),'install-lib-static'],'x264-build',x264build);
  await cmake('x265',['-DENABLE_SHARED=OFF','-DENABLE_CLI=OFF','-DENABLE_LIBNUMA=OFF','-DENABLE_SVT_HEVC=OFF','-DENABLE_ALPHA=OFF','-DENABLE_MULTIVIEW=OFF','-DENABLE_SCC_EXT=OFF'],join(source('x265'),'source'));
  await cmake('freetype',['-DFT_DISABLE_ZLIB=ON','-DFT_DISABLE_BZIP2=ON','-DFT_DISABLE_PNG=ON','-DFT_DISABLE_HARFBUZZ=ON','-DFT_DISABLE_BROTLI=ON']);
  await cmake('harfbuzz',['-DHB_BUILD_SUBSET=OFF','-DHB_BUILD_UTILS=OFF','-DHB_HAVE_FREETYPE=ON','-DHB_HAVE_GLIB=OFF','-DHB_HAVE_ICU=OFF','-DHB_HAVE_CAIRO=OFF','-DHB_HAVE_GRAPHITE2=OFF']);
  console.log('Building dav1d');
  await execute('meson',['setup',join(build,'dav1d'),source('dav1d'),`--prefix=${prefix}`,'--libdir=lib','--buildtype=release','--default-library=static','-Denable_tools=false','-Denable_tests=false','-Denable_examples=false'],'dav1d');
  await execute('meson',['compile','-C',join(build,'dav1d'),'-j',String(jobs)],'dav1d');
  await execute('meson',['install','-C',join(build,'dav1d')],'dav1d');
  const ffbuild=join(build,'ffmpeg');await mkdir(ffbuild,{recursive:true});
  // pkgconf escapes non-ASCII absolute prefixes byte by byte. Give FFmpeg
  // relative include/library paths, also keeping workspace paths out of output.
  const ffpc=join(ffbuild,'pkgconfig');await mkdir(ffpc,{recursive:true});
  for(const directory of ['lib/pkgconfig','share/pkgconfig'])for(const name of await readdir(join(prefix,directory)).catch(()=>[])){
    if(name.endsWith('.pc'))await writeFile(join(ffpc,name),(await readFile(join(prefix,directory,name),'utf8')).replaceAll(shellPath(prefix),'../../prefix').replaceAll(slash(prefix),'../../prefix').replaceAll(prefix,'../../prefix'));
  }
  env.PKG_CONFIG_LIBDIR=ffpc;
  // Native Windows pkgconf relocates .pc prefixes by default. These deliberately
  // relative paths belong to the build directory, not pkgconf's guessed prefix.
  env.PKG_CONFIG_DONT_DEFINE_PREFIX='1';
  await execute(join(prefix,'bin',process.platform==='win32'?'pkg-config.exe':'pkg-config'),['--static','--cflags','--libs','freetype2','harfbuzz','x264','x265','dav1d','libwebp'],'pkg-config-flags',ffbuild);
  await writeFile(join(source('ffmpeg'),'VERSION'),'9.0.2\n');
  env.CFLAGS+=` -I${slash(join(prefix,'include'))}`;
  env.CXXFLAGS=env.CFLAGS;
  env.LDFLAGS+=` -L${slash(join(prefix,'lib'))}`;
  const configure=['--prefix=/motionharness-media','--disable-autodetect','--enable-gpl','--disable-nonfree','--disable-version3','--disable-debug','--disable-doc','--disable-ffplay','--disable-network','--disable-shared','--enable-static','--pkg-config-flags=--static','--enable-zlib','--enable-libwebp','--enable-libx264','--enable-libx265','--enable-libdav1d','--enable-libfreetype','--enable-libharfbuzz',
    // FFmpeg 9's Media Foundation encoder uses D3D11 types even for its CPU
    // input path; explicitly enable that system API with autodetection off.
    ...(process.platform==='darwin'?['--enable-videotoolbox','--enable-audiotoolbox','--extra-libs=-lc++']:['--target-os=mingw32','--enable-mediafoundation','--enable-d3d11va','--extra-libs=-lstdc++ -lwinpthread'])];
  console.log('Building GPL FFmpeg and ffprobe');
  try { await execute('bash',[shellPath(join(source('ffmpeg'),'configure')),...configure],'ffmpeg-configure',ffbuild); }
  catch(error){
    const details=join(ffbuild,'ffbuild/config.log');
    if(await exists(details)){await cp(details,join(logs,'ffmpeg-config-details.log'));console.error((await readFile(details,'utf8')).slice(-16000));}
    throw error;
  }
  await execute('make',['-j',String(jobs),...['ffmpeg','ffprobe'].map(name=>name+(process.platform==='win32'?'.exe':''))],'ffmpeg-build',ffbuild);
  const staging=join(work,'result.pending');await rm(staging,{recursive:true,force:true});
  for(const dir of ['media','licenses/media/sources','licenses/media/notices','licenses/media/rebuild'])await mkdir(join(staging,dir),{recursive:true});
  const suffix=process.platform==='win32'?'.exe':'';
  const binaries={};
  for(const name of ['ffmpeg','ffprobe']){
    const target=join(staging,`media/${name}${suffix}`);
    await cp(join(ffbuild,name+suffix),target);await chmod(target,0o755);
    const bytes=await readFile(target);
    if(bytes.includes(Buffer.from(work)))throw new Error('Media executable leaked the build directory');
    binaries[name]=sha256(bytes);
  }
  const configuration=await execute(join(staging,`media/ffmpeg${suffix}`),['-version'],'ffmpeg-version');
  const license=await execute(join(staging,`media/ffmpeg${suffix}`),['-L'],'ffmpeg-license');
  assertAuditedConfiguration(configuration);
  if(!license.includes('GNU General Public License')||license.includes('Lesser General Public License'))throw new Error('Compiled FFmpeg is not GPL');
  const libraries={};
  for(const name of ['ffmpeg','ffprobe']){
    const file=join(staging,`media/${name}${suffix}`);
    if(process.platform==='darwin'){
      const output=await execute('otool',['-L',file],`libraries-${name}`);
      libraries[name]=output.split('\n').slice(1).map(line=>line.trim().split(' ')[0]).filter(Boolean);
      if(libraries[name].some(path=>!path.startsWith('/usr/lib/')&&!path.startsWith('/System/Library/Frameworks/')))throw new Error('Media binary depends on a non-system dynamic library');
    }else{
      const output=await execute('objdump',['-p',file],`libraries-${name}`);
      libraries[name]=[...output.matchAll(/DLL Name:\s*(\S+)/g)].map(match=>match[1]);
      assertWindowsLibraries(libraries[name]);
    }
  }
  for(const item of sourceLock.sources){
    await cp(join(sourceCache,item.archive),join(staging,'licenses/media/sources',item.archive));
    for(const notice of item.notices){const target=join(staging,'licenses/media/notices',item.name,notice);await mkdir(dirname(target),{recursive:true});await cp(join(source(item.name),notice),target);}
  }
  for(const name of ['build.mjs','sources.json','README.md','LICENSE'])await cp(join(here,name),join(staging,'licenses/media/rebuild',name));
  for(const patch of sourceLock.patches??[]){const target=join(staging,'licenses/media/rebuild',patch.file);await mkdir(dirname(target),{recursive:true});await cp(join(here,patch.file),target);}
  const runtimeNotices={};let runtimePackages;
  if(process.platform==='win32'){
    // Static MinGW runtime code still carries notices. Resolve the actual
    // compiler installation rather than assuming a machine-wide C: location.
    let compilerRoot=dirname(await realpath((await execute(env.CC,['-print-file-name=crt2.o'],'toolchain')).trim()));
    while(!await exists(join(compilerRoot,'share/licenses/crt/COPYING'))){
      const parent=dirname(compilerRoot);
      if(parent===compilerRoot)throw new Error('MSYS2 compiler runtime licenses are missing');
      compilerRoot=parent;
    }
    for(const name of ['crt','headers','winpthreads','libgcc','libstdc++']){
      const directory=join(compilerRoot,'share/licenses',name),target=join(staging,'licenses/media/notices/toolchain',name);
      await mkdir(target,{recursive:true});runtimeNotices[name]=[];
      for(const file of await readdir(directory)){
        if(!(await stat(join(directory,file))).isFile())throw new Error(`Unexpected runtime notice layout: ${name}`);
        const bytes=await readFile(join(directory,file));await writeFile(join(target,file),bytes);
        runtimeNotices[name].push({name:file,sha256:sha256(bytes)});
      }
    }
    runtimePackages=(await execute('pacman',['-Q',...['gcc','crt','headers','winpthreads','libgcc','libstdc++'].map(name=>`mingw-w64-x86_64-${name}`)],'toolchain')).trim();
  }
  const manifest={format:'mh-media-build',formatVersion:1,platform,recipeHash,configuration,license,configure,binaries,libraries,
    sources:sourceLock.sources,toolchain:{cc:(await execute(env.CC,['--version'],'toolchain')).split('\n')[0],cmake:(await execute('cmake',['--version'],'toolchain')).split('\n')[0],...(runtimePackages?{runtimePackages,runtimeNotices}:{})}};
  await writeFile(join(staging,'media-build.json'),JSON.stringify(manifest,null,2)+'\n');
  await cp(join(staging,'media-build.json'),join(staging,'licenses/media/build.json'));
  await rm(result,{recursive:true,force:true});await rename(staging,result);
  await auditMedia(result);
  return result;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const args=process.argv.slice(2);let work,sourceCache;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--work')work=args[++i];else if(args[i]==='--source-cache')sourceCache=args[++i];else throw new Error(`Unknown option: ${args[i]}`);
  }
  if(!work)throw new Error('Usage: node build.mjs --work <new build directory> [--source-cache <source archive directory>]');
  console.log(await buildMedia({work,sourceCache}));
}
