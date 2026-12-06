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
const onDark=[
 ['#30312f','#f4f4f2'],['#222321','#e9e9e6'],['#111211','#d8d8d4'],
 ['#9a9996','#5c5e5a'],['#686966','#9a9996'],['#272927','#d4d2ce'],
 ['#aca9a2','#3a3a3c'],['#aaa8a2','#454547'],['#a5a49f','#5c5c60'],['#868783','#7a7a7e'],
 ['#272826','#c8c8c4'],['#777873','#9a9996'],
];
let adaptiveSymbol=symbol;
for(const [light,dark] of onDark){
 adaptiveSymbol=adaptiveSymbol.replaceAll(`stop-color="${light}"`,`style="stop-color:light-dark(${light},${dark})"`);
}
const wordmarkDefs=wordmark.map((glyph,i)=>glyph.fade
 ?`<linearGradient id="mh-rec-fade-${i}" gradientUnits="userSpaceOnUse" x1="0" y1="${glyph.fade.y}" x2="0" y2="0"><stop stop-color="white"/><stop offset="1" stop-color="black"/></linearGradient><mask id="mh-rec-term-${i}" maskUnits="userSpaceOnUse" x="0" y="-50" width="1800" height="1600"><rect x="0" y="-50" width="1800" height="1600" fill="white"/><rect x="${glyph.fade.x}" y="-50" width="${glyph.fade.width}" height="${glyph.fade.y+50}" fill="url(#mh-rec-fade-${i})"/></mask>`
 :'').join('');
const wordmarkPaths=wordmark.map((glyph,i)=>`<g transform="translate(${glyph.x} ${glyph.baseline}) scale(${glyph.scale} ${-glyph.scale})"><g${glyph.fade?` mask="url(#mh-rec-term-${i})"`:''}><path d="${glyph.outline}" fill="currentColor" fill-rule="evenodd"/></g></g>`).join('');
const chinesePaths=chinese.map(glyph=>`<path d="${glyph.outline}"/>`).join('');
const recoveryBrand=`<svg class="studio-reconnect-mark" viewBox="0 0 292 180" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${adaptiveSymbol}</svg><svg class="studio-reconnect-wordmark" viewBox="0 0 334 148" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><defs>${wordmarkDefs}</defs>${wordmarkPaths}<g fill="currentColor">${chinesePaths}</g></svg>\n`;
const outputs={
 'src/components/workspace/studio-brand-art.ts':`export const studioSymbolArtwork = ${JSON.stringify(symbol)};\nexport const studioWordmarkGlyphs = ${rows(wordmark)};\nexport const studioWordmarkChinese = ${rows(chinese)};\n`,
 'src/styles/textures.css':`[data-studio-shell],[data-studio-chrome]{\n${textures.join('\n')}\n}\n`,
 'src/styles/recovery-brand.html':recoveryBrand,
};
for(const [path,content] of Object.entries(outputs)){
 if(process.argv.includes('--check')){
  if(await read(path)!==content)throw new Error(`Brand artwork is stale: run node packages/studio/scripts/build-brand.mjs (${path})`);
 }else await writeFile(new URL(path,root),content);
}
