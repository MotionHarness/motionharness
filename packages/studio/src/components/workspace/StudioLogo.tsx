import {useId,useMemo,type SVGProps} from 'react';
import {useStudioTheme} from '../../lib/theme.js';
import {studioSymbolArtwork,studioWordmarkChinese,studioWordmarkGlyphs} from './studio-brand-art.js';

function BrandArtwork({artwork,...props}:SVGProps<SVGSVGElement>&{artwork:string}) {
 const prefix=`mh-brand-${useId().replace(/:/g,'')}`;
 const markup=useMemo(()=>({__html:artwork.replace(/id="([^"]+)"/g,`id="${prefix}-$1"`).replace(/url\(#([^)]+)\)/g,`url(#${prefix}-$1)`)}),[artwork,prefix]);
 return <svg {...props} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" dangerouslySetInnerHTML={markup}/>;
}
// The site's own recolouring of the symbol for a black ground: white-led strokes,
// trails lifted out of the dark (products/website SymbolOnDark).
const onDark:[string,string][]=[
 ['#30312f','#f4f4f2'],['#222321','#e9e9e6'],['#111211','#d8d8d4'],
 ['#9a9996','#5c5e5a'],['#686966','#9a9996'],['#272927','#d4d2ce'],
 ['#aca9a2','#3a3a3c'],['#aaa8a2','#454547'],['#a5a49f','#5c5c60'],['#868783','#7a7a7e'],
 ['#272826" stop-opacity="0.34','#c8c8c4" stop-opacity="0.3'],['#777873" stop-opacity="0.22','#9a9a96" stop-opacity="0.24'],
];
const studioSymbolOnDark=onDark.reduce((source,[from,to])=>source.split(from).join(to),studioSymbolArtwork);
// The welcome uses the website's stone and sun maps already embedded in Studio CSS.
const welcomeMaterials=`
 <filter id="symbol-mh-stone" filterUnits="userSpaceOnUse" x="145" y="182" width="188" height="142" color-interpolation-filters="sRGB">
  <feFlood flood-color="white" result="base"/>
  <feImage data-brand-texture="stone" x="131" y="158" width="218" height="218" result="texture"/>
  <feComponentTransfer in="texture" result="tone">
   <feFuncR type="linear" slope=".78" intercept=".3"/><feFuncG type="linear" slope=".78" intercept=".3"/><feFuncB type="linear" slope=".78" intercept=".3"/>
  </feComponentTransfer>
  <feComposite in="tone" in2="base" operator="over" result="stone"/>
  <feComposite in="SourceGraphic" in2="stone" operator="arithmetic" k1="1"/>
 </filter>
 <filter id="symbol-mh-sun" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
  <feImage data-brand-texture="sun" x="336.1" y="184.8" width="59.4" height="59.4"/>
  <feComponentTransfer>
   <feFuncR type="linear" slope="1.08"/><feFuncG type="linear" slope="1.08"/><feFuncB type="linear" slope="1.08"/>
  </feComponentTransfer>
  <feComposite in2="SourceGraphic" operator="atop"/>
 </filter>`;
const strokeNames=['first','second','third'];
// Reveal the official paths in their own coordinate space, including their ink and trails.
const studioSymbolDrawing=strokeNames.reduce((source,name,index)=>{
 const id='symbol-mh-draw-'+name;
 return source
  .replace('</defs>',`<mask id="${id}" maskUnits="userSpaceOnUse" x="125" y="166" width="292" height="180"><path data-brand-stroke="${index}" fill="white" transform="translate(125 166)"/></mask></defs>`)
  .replace(`id="symbol-mh-${name}-stroke"`,`id="symbol-mh-${name}-stroke" mask="url(#${id})"`);
},studioSymbolOnDark)
 .replace('</defs>',welcomeMaterials+'</defs>')
 .replace('<g id="symbol-mh-motion-trails"','<g filter="url(#symbol-mh-stone)"><g id="symbol-mh-motion-trails"')
 .replace('id="symbol-mh-motion-trails"','id="symbol-mh-motion-trails" opacity="0"')
 .replace('<circle id="symbol-mh-orange-dot"','</g><circle id="symbol-mh-orange-dot" filter="url(#symbol-mh-sun)" opacity="0"');

/** Website artwork remains independent so symbol and lettering can be sized separately. */
export function StudioLogo({dark=false,drawing=false,...props}:SVGProps<SVGSVGElement>&{dark?:boolean;drawing?:boolean}) {
 return <BrandArtwork viewBox="0 0 292 180" {...props} artwork={drawing?studioSymbolDrawing:dark?studioSymbolOnDark:studioSymbolArtwork}/>;
}
/** The same pen paths the site uses to draw its wordmark. The outline stays in place. */
export function StudioWordmarkDrawing(props:SVGProps<SVGSVGElement>) {
 const id='mh-lettering-'+useId().replaceAll(':','');
 return <svg {...props} viewBox="0 0 334 148" aria-hidden="true" focusable="false">
  <defs>{studioWordmarkGlyphs.map((glyph,i)=><g key={i}>
   <mask id={id+'-draw-'+i} maskUnits="userSpaceOnUse" x="-30" y="-30" width={glyph.letter==='M'?1340:1100} height={glyph.letter==='i'?1380:1300}>
    <path data-brand-pen={i} d={glyph.growth} pathLength="1" fill="none" stroke="white" strokeWidth={glyph.strokeWidth}
     strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1 1" strokeDashoffset="1" opacity="0"/>
   </mask>
   {glyph.fade&&<>
    <linearGradient id={id+'-fade-'+i} gradientUnits="userSpaceOnUse" x1="0" y1={glyph.fade.y} x2="0" y2="0">
     <stop stopColor="white"/><stop offset="1" stopColor="black"/>
    </linearGradient>
    <mask id={id+'-terminal-'+i} maskUnits="userSpaceOnUse" x="0" y="-50" width="1800" height="1600">
     <rect x="0" y="-50" width="1800" height="1600" fill="white"/>
     <rect x={glyph.fade.x} y="-50" width={glyph.fade.width} height={glyph.fade.y+50} fill={`url(#${id}-fade-${i})`}/>
    </mask>
   </>}
  </g>)}</defs>
  {studioWordmarkGlyphs.map((glyph,i)=><g key={i} transform={`translate(${glyph.x} ${glyph.baseline}) scale(${glyph.scale} ${-glyph.scale})`}>
   <g mask={glyph.fade?`url(#${id}-terminal-${i})`:undefined}>
    <path d={glyph.outline} fill="currentColor" fillRule="evenodd" mask={`url(#${id}-draw-${i})`}/>
   </g>
  </g>)}
  <g data-brand-chinese="" fill="currentColor" opacity="0">{studioWordmarkChinese.map(glyph=><path key={glyph.letter} d={glyph.outline}/>)}</g>
 </svg>;
}
/** The theme-appropriate symbol; `data-writing` draws its three strokes and sets the dot once. */
export function StudioMark({writing=false,...props}:SVGProps<SVGSVGElement>&{writing?:boolean}) {
 return <StudioLogo {...props} dark={useStudioTheme().theme==='dark'} className={['studio-symbol',props.className].filter(Boolean).join(' ')} data-writing={writing||undefined}/>;
}
