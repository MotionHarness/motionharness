import {OpeningBall} from './OpeningBall.js';
/** Only scene initialization owns this surface; ordinary frame preparation does not. */
export function PreviewLoading(){
 return <div className="studio-preview-loading" data-studio-canvas-overlay=""><div className="studio-preview-loading-art"><OpeningBall/></div></div>;
}
