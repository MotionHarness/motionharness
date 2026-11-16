import {readFile,writeFile} from 'node:fs/promises';

const root=new URL('../',import.meta.url);
// Git may check text out as CRLF on Windows; generated artwork uses LF.
const read=async path=>(await readFile(new URL(path,root),'utf8')).replace(/\r\n/g,'\n');
function artwork(svg,prefix){
 return svg.slice(svg.indexOf('>',svg.indexOf('<svg'))+1,svg.lastIndexOf('</svg>'))
  .replace(/<(title|desc)\b[^>]*>[\s\S]*?<\/\1>/g,'')
  .replace(/id="([^"]+)"/g,`id="${prefix}-$1"`)
  .replace(/url\(#([^)]+)\)/g,`url(#${prefix}-$1)`);
}
let symbol=artwork(await read('branding/symbol.svg'),'symbol');
symbol=symbol.replace(/<(linearGradient|mask) id="symbol-mh-(?:m-fade|n-fade|e-fade|wordmark-fades)"[\s\S]*?<\/\1>/g,'');
const glyphs=async name=>JSON.parse(await read('branding/'+name+'.json'));
const [wordmark,chinese]=await Promise.all([glyphs('wordmark-data'),glyphs('wordmark-chinese')]);
const rows=values=>'[\n'+values.map(value=>' '+JSON.stringify(value)+',\n').join('')+']';
const textures=await Promise.all(['stone','rock','grunge','sun'].map(async name=>{
 const bytes=await readFile(new URL(`branding/textures/${name}.webp`,root));
 return `  --studio-tex-${name}:url("data:image/webp;base64,${bytes.toString('base64')}");`;
}));
const outputs={
 'src/components/workspace/studio-brand-art.ts':`export const studioSymbolArtwork = ${JSON.stringify(symbol)};\nexport const studioWordmarkGlyphs = ${rows(wordmark)};\nexport const studioWordmarkChinese = ${rows(chinese)};\n`,
 'src/styles/textures.css':`[data-studio-shell],[data-studio-chrome]{\n${textures.join('\n')}\n}\n`,
};
for(const [path,content] of Object.entries(outputs)){
 if(process.argv.includes('--check')){
  if(await read(path)!==content)throw new Error(`Brand artwork is stale: run node packages/studio/scripts/build-brand.mjs (${path})`);
 }else await writeFile(new URL(path,root),content);
}
