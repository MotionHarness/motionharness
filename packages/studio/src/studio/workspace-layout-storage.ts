import type {DockTab,WorkspaceLayout} from '../components/workspace/WorkspaceShell.js';

/** Panel sizes depend on the screen, so they stay in this browser. Each Studio
 * variant keeps its own layout; a stored value is only a hint, clamped on read. */
export type WorkspaceLayoutVariant='standard'|'pro';
const key=(variant:WorkspaceLayoutVariant)=>`mh.studio.layout.${variant}`;
const DOCK_TABS:readonly DockTab[]=['properties','controls','notes','global','camera','history'];
const size=(value:unknown,min:number,max:number)=>typeof value==='number'&&Number.isFinite(value)?Math.min(max,Math.max(min,Math.round(value))):undefined;

export function readWorkspaceLayout(variant:WorkspaceLayoutVariant):Partial<WorkspaceLayout>{
 let stored:unknown;
 try{stored=JSON.parse(localStorage.getItem(key(variant))??'null');}catch{return {};}
 if(!stored||typeof stored!=='object'||Array.isArray(stored))return {};
 const value=stored as Record<string,unknown>,layout:Partial<WorkspaceLayout>={};
 const dock=size(value.dockWidth,260,560),timeline=size(value.timelineHeight,96,1200),standardTimeline=size(value.standardTimelineHeight,96,1200);
 if(dock!==undefined)layout.dockWidth=dock;
 if(timeline!==undefined)layout.timelineHeight=timeline;
 if(standardTimeline!==undefined)layout.standardTimelineHeight=standardTimeline;
 for(const flag of ['timelineCollapsed','dockCollapsed','railExpanded'] as const)if(typeof value[flag]==='boolean')layout[flag]=value[flag] as boolean;
 if(typeof value.dockTab==='string'&&(DOCK_TABS as readonly string[]).includes(value.dockTab))layout.dockTab=value.dockTab as DockTab;
 return layout;
}

export function writeWorkspaceLayout(variant:WorkspaceLayoutVariant,layout:WorkspaceLayout){
 const {dockWidth,timelineHeight,standardTimelineHeight,timelineCollapsed,dockCollapsed,railExpanded,dockTab}=layout;
 try{localStorage.setItem(key(variant),JSON.stringify({dockWidth,timelineHeight,standardTimelineHeight,timelineCollapsed,dockCollapsed,railExpanded,dockTab}));}catch{/* Storage is optional. */}
}
