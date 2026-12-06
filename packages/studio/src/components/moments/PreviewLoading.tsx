/** Only scene initialization owns this surface; ordinary frame preparation does not. */
export function PreviewLoading(){
 return <div className="studio-preview-loading" data-studio-canvas-overlay=""/>;
}
