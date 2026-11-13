import {useId,type SVGProps} from 'react';
import {useStudioTheme} from '../../lib/theme.js';
import {studioSymbolArtwork} from './studio-brand-art.js';

function BrandArtwork({artwork,...props}:SVGProps<SVGSVGElement>&{artwork:string}) {
 const prefix=`mh-brand-${useId().replace(/:/g,'')}`;
 const markup=artwork.replace(/id="([^"]+)"/g,`id="${prefix}-$1"`).replace(/url\(#([^)]+)\)/g,`url(#${prefix}-$1)`);
 return <svg {...props} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" dangerouslySetInnerHTML={{__html:markup}}/>;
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

/** Website artwork remains independent so symbol and lettering can be sized separately. */
export function StudioLogo({dark=false,...props}:SVGProps<SVGSVGElement>&{dark?:boolean}) {
 return <BrandArtwork {...props} viewBox="0 0 292 180" artwork={dark?studioSymbolOnDark:studioSymbolArtwork}/>;
}
/** The theme-appropriate symbol; `data-writing` draws its three strokes and sets the dot once. */
export function StudioMark({writing=false,...props}:SVGProps<SVGSVGElement>&{writing?:boolean}) {
 return <StudioLogo {...props} dark={useStudioTheme().theme==='dark'} className={['studio-symbol',props.className].filter(Boolean).join(' ')} data-writing={writing||undefined}/>;
}
