import {useState,type RefObject} from 'react';
import type {Placement} from '@floating-ui/dom';
import {StudioQuickStartCallout} from './StudioQuickStart.js';
import {useStudioQuickStartSpotlight} from './StudioQuickStartSpotlight.js';

const areas=[
 {id:'project',label:'工程菜单',detail:'从这里新建、打开工程，也能导入或打包 .vmg。界面语言和标记自动同步也在这个菜单。',selector:'.studio-brand-menu',side:'bottom-start'},
 {id:'preview',label:'预览区',detail:'这里显示当前播放头对应的画面。缩放、平移只改变查看方式，不会改变导出的画面。',selector:'[data-quick-start-anchor="preview"]',side:'bottom'},
 {id:'tools',label:'工具栏',detail:'在这里切换选择和素材等工具。需要微调图层或参数时，可以配合右侧面板使用。',selector:'.studio-toolrail',side:'right-start'},
 {id:'agent',label:'To Agent',detail:'在这里给当前工程写修改要求。可以直接写某一刻的改动，也可以先点选或框选画面位置。',selector:'.studio-agent-pair',side:'top-start'},
 {id:'dock',label:'右侧面板',detail:'「修改单」里可以查看待处理和已完成的标记；「版本」用来查看或恢复工程的历史版本。',selector:'.studio-right-dock',side:'left-start'},
 {id:'timeline',label:'播放与时间线',detail:'播放、暂停或拖动播放头，可以定位到具体时刻。工程的标记和音轨也会显示在时间线上。',selector:'.studio-timeline-panel',side:'top-start'},
 {id:'export',label:'导出',detail:'打开导出设置，选好格式与范围，再保存成片。要把可编辑工程交给别人，可以从工程菜单导出 .vmg。',selector:'[data-quick-start-anchor="export"]',side:'bottom-end'},
] as const satisfies readonly {id:string;label:string;detail:string;selector:string;side:Placement}[];

export function StudioQuickStartOverview({root,pro,dockOpen,visible,onNext,onSkip}:{
 root:RefObject<HTMLElement|null>;pro:boolean;dockOpen:boolean;visible:boolean;onNext():void;onSkip():void;
}){
 const [index,setIndex]=useState(0),spotlight=useStudioQuickStartSpotlight();
 const shown=pro?areas:areas.filter(area=>area.id!=='tools');
 const area=shown[index],last=index===shown.length-1;
 const closedDock=area.id==='dock'&&!dockOpen;
 const description=closedDock?'点右侧把手展开面板，查看修改单和版本。':area.id==='dock'&&pro?'查看修改单、版本和可编辑属性。「修改单」集中管理标记，「版本」可以查看或恢复历史。':area.detail;
 return <StudioQuickStartCallout root={root} stage="overview" step={area.id} selector={closedDock?'[data-quick-start-anchor="notes-handle"]':area.selector}
  placement={closedDock?'left':area.side} visible={visible} focusOnOpen={index===0} decoration={spotlight}
  kicker="认识 Studio" progress={String(index+1).padStart(2,'0')+' / '+String(shown.length).padStart(2,'0')}
  heading={area.label} description={description} nextLabel={last?'开始操作指引':'下一步'}
  onNext={()=>last?onNext():setIndex(index+1)} onSkip={onSkip}/>;
}
