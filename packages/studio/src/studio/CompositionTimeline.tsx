import {TimelinePlayhead,TimelineRuler} from '@motionharness/ui/timeline';
import {ProAudioTimeline} from '../components/timeline/ProAudioTimeline.js';
import type {AuthorComputed} from './work-runtime.js';
import {timelineAxis,TimelineRulerTicks} from '../components/timeline/TimelineAxis.js';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import { useTimelineCurves, type CurveSelection } from './timeline-curves.js';
import type { ValueCurve } from './value-graph.js';
import { useLayerSearch } from "./layer-search.js";
import { LayerSearchTools } from "../components/layers/LayerSearchTools.js";
import {useTimelineMarquee,TimelineSelectionPreview} from './useTimelineMarquee.js';
import {hitTimelineSelection,isTimelineSelectionInput,type TimelineSelection,type TimelineSelectable} from './timeline-selection.js';
import {timelineRangeBounds,timelineMarkerItems} from './timeline-selection-geometry.js';
import {studioMarkerData,markerTimelineLane} from './marker-data.js';
import { KeyframeNavigation } from '../components/timeline/KeyframeNavigation.js';
import { keyframeSnapTargets, snapKeyframeDelta, navigationKeyframes } from './keyframe-interaction.js';
import {audioMuteState} from './audio-state.js';
import {useTimelinePointerDrag, useTimelineDragCommit, type TimelineCommitResult} from './timeline-drag.js';
import { useStudioScope, inStudioScope } from './scope.js';
import {useAiMarkers} from './ai-markers.js';
import {TimelineMenuTime} from '../components/timeline/TimelineMenuTime.js';
import {useSyncExternalStore} from 'react';
import {keyframeClipboard} from './keyframe-clipboard.js';
import {PointerMenu} from '../components/common/PointerMenu.js';
import {DropdownMenuItem,DropdownMenuSeparator} from '@motionharness/ui/dropdown-menu';
import {InstanceContextMenu,type InstanceMenuTarget} from '../components/layers/InstanceContextMenu.js';
import {keyframeTrackIdentity,sameKeyframe} from './keyframe-index.js';
import { TimelineRowsView, TimelineKeyMarkers, PlayheadPosition, TimelinePlayheadLayer, type TimelineRowActions } from '../components/timeline/TimelineRow.js';
import { useTimelineNavigation } from "./useTimelineNavigation.js";
import { useTimelineGestures } from './useTimelineGestures.js';
import { useTimelineRanges, type TimelineGeometry } from '../components/timeline/TimelineRanges.js';
import type { InstanceTiming } from '@motionharness/sdk';
import { useMemo } from "react";
import { studioKeyframes } from "./keyframe-index.js";
import { animationDocument } from './animation-document.js';
import { studioTimeRanges } from './time-range-cache.js';
import type { TimelineRangeMove } from './timeline-range-preview.js';
import { useVirtualTimelineRows } from './useVirtualTimelineRows.js';
import { KeyframeContextMenu, type KeyframeMenuTarget } from '../components/timeline/KeyframeContextMenu.js';
import type { CompositionOperation } from '@motionharness/core/composition-commands';
import type { TimelineRow } from './timeline-rows.js';
import type { ProDestination } from './pro-navigation.js';
import type { ReactNode, Dispatch, SetStateAction } from 'react';
import { InfoHelp } from "../components/common/InfoHelp.js";
import { TimelineScrollbar } from "./TimelineScrollbar.js";
import { createTimelinePan } from './timeline-pan.js';
import {flushSync} from 'react-dom';
import { PanelDivider } from "../components/workspace/PanelDivider.js";
import { timelineRows } from "./timeline-rows.js";
import { effectDragType } from "./effect-drop.js";
import { useStudioI18n } from "../lib/i18n.js";
import {

  resolveCompositionKeyframeSelection,
} from "@motionharness/core/composition-keyframes";
import { Activity, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { CompositionSchema } from "@motionharness/sdk";
import {
  compositionInstanceNames,
  compositionInstanceOwners,
  type CompositionDocument,
} from "@motionharness/core/composition";
import {LinkedVideoBand,useLinkedVideo} from './linked-video.js';
import {timingLockReason} from './timing-lock.js';
import type { KeyframeReference } from "@motionharness/core/composition-keyframes";
import {
  createTimelineState,
  timelineClientToPixel,
  timelineTimeToPixel,
  type TimelineState,
  type TimelineOperation,
} from "./timeline.js";
export interface TimelineGraphModel {
  revealKey(key:KeyframeReference):void;
  view: TimelineState;
  curves: ValueCurve[];
  selection: CurveSelection;
  snapFrames: boolean;
  snapTargets(keys: readonly KeyframeReference[]): number[];
}
const emptySelection:readonly string[]=[];
const markerControls='[data-time-marker-id],[data-time-marker-resize-id],[data-marker-range-draft],[data-marker-layer-badge]';
export function CompositionTimeline({
  document, previewDocument, previewMove,
  schema,
  renderAudio, audioResources, audioLayout, savedAudioLayout, composition, renderRetime, renderInstanceMarkers, openRetime, retimeInstances,
  addMarkerAt, addKeysAt, canAddKeysAt,
  renderMarkers,
  soloIds,
  toggleSolo,
  toggleMuted,
  time,
  seek,
  seekTimeline=seek,
  move,
  view,
  selectedKeys,
  selectedReferences,
  navigateKeys,
  selectKey,
  moveSelection,
  selectKeys,
  hiddenInstances = emptySelection,
  onTimelineDisplay,
  selectedInstances = emptySelection,
  revealTarget,
  selectInstance,inspectKey,selectMarquee,selectedMarkers=[],beginMarquee,
  operation,
  locked = false,
  navigationLocked = locked,
  contextKey,
  dropEffect,
  setVisible,
  reorder,
  onKeyframeGestureChange,
  onToggleCurveMode,
  commitTiming, previewTiming,
  active=true, playing=false, labelsOnly=false, curveCheckbox, curveLegend, curveMode=false, renderGraph, disclosure, headingSize, commitKeys, editKeys,
}: {
  addMarkerAt?(time:number):void; addKeysAt?(time:number,instanceId?:string,track?:KeyframeReference):void; canAddKeysAt?(instanceId?:string,track?:KeyframeReference):boolean;
  curveMode?:boolean; renderGraph?(model:TimelineGraphModel):ReactNode;
  active?:boolean; playing?:boolean; labelsOnly?:boolean; curveCheckbox?(row:TimelineRow):ReactNode; curveLegend?(row:TimelineRow):ReactNode;
  revealTarget?: ProDestination & {nearest?:boolean;centerTime?:boolean};
  disclosure?:[Set<string>,Dispatch<SetStateAction<Set<string>>>]; headingSize?:[number,Dispatch<SetStateAction<number>>];
  commitKeys?(operations:CompositionOperation[],revision:number):Promise<TimelineCommitResult>; editKeys?():void;
  onKeyframeGestureChange?(active: boolean): void;
  onToggleCurveMode?(): void;
  commitTiming?(id:string,timing:InstanceTiming,revision:number):Promise<TimelineCommitResult>;
  previewTiming?(document?:CompositionDocument, move?:TimelineRangeMove):void;
  dropEffect?(instanceId: string, payload: string): void;
  reorder?(instanceId: string, targetId: string, revision: number): Promise<void>;
  setVisible?(instanceId: string, visible: boolean, revision: number): Promise<void>;
  contextKey?: string;
  document: CompositionDocument;previewDocument?:CompositionDocument;previewMove?:TimelineRangeMove;
  schema: CompositionSchema;
  renderMarkers?(view:import('../components/timeline/TimelineRanges.js').TimelineGeometry,visible?:ReadonlySet<string>):ReactNode;
  renderInstanceMarkers?(id:string,view:import('../components/timeline/TimelineRanges.js').TimelineGeometry,visible?:ReadonlySet<string>,includeHidden?:boolean):ReactNode;
  renderRetime?(id:string,view:import('../components/timeline/TimelineRanges.js').TimelineGeometry):ReactNode;openRetime?(id:string):void;retimeInstances?:ReadonlySet<string>;
  audioResources?:CompositionResources;composition?:AuthorComputed;
  audioLayout?:import('./pro-audio-layout.js').ProAudioLayoutStore;savedAudioLayout?:import('@motionharness/project-format').AudioLayout|null;
  renderAudio?(id:string,view:import('../components/timeline/TimelineRanges.js').TimelineGeometry):ReactNode;
  soloIds?:ReadonlySet<string>;toggleSolo?(id:string):void;toggleMuted?(id:string):void;
  time: number;
  seek(time: number): void;
  seekTimeline?(time:number):void;
  move(
    instanceId: string,
    parameter: string,
    keyframeId: string,
    time: number,
  ): Promise<TimelineCommitResult>;
  view?: TimelineState;
  selectedKeys?: readonly string[];
  selectedReferences?:readonly KeyframeReference[];
  navigateKeys?(keys:readonly KeyframeReference[]):void;
  selectKey?(key: KeyframeReference, additive?: boolean): void;
  selectKeys?(keys: readonly KeyframeReference[], additive: boolean): void;
  moveSelection?(
    keys: readonly KeyframeReference[],
    delta: number,
    expectedRevision: number,
  ): Promise<TimelineCommitResult>;
  hiddenInstances?: readonly string[];
  onTimelineDisplay?(id: string, visible: boolean): void;
  selectedInstances?: readonly string[];
  selectInstance?(id: string, track?: KeyframeReference): void;
  inspectKey?(key: KeyframeReference): void;
  selectMarquee?(selection:TimelineSelection):void;
  selectedMarkers?:TimelineSelection['markers'];beginMarquee?():void;
  operation?(op: TimelineOperation): void;
  locked?: boolean;
  /** Seeking, panning and zooming. Defaults to `locked`; a read-only Studio keeps navigation. */
  navigationLocked?: boolean;
}) {
  const { text } = useStudioI18n();
  const aiMarkers=useAiMarkers();
  const markerClick=useRef(false);
  const studioScope = useStudioScope();
  const ruler = useRef<HTMLDivElement>(null),
    root = useRef<HTMLElement>(null),
    [width, setWidth] = useState(view?.width ?? 400),
    [viewportHeight, setViewportHeight] = useState(220),
    [ghost, setGhost] = useState<{
      id: string;
      time: number;
      delta: number;
      ids: readonly string[];
    }>();
  const drag = useRef<{
      instanceId: string;
      parameter?: string;
      keys: KeyframeReference[];
      key: KeyframeReference;
      times: number[];
      targets: number[];
      revision: number;
      id: string;
      startX: number;
      time: number;
      original: number;
      mapping: TimelineState;
      rect: DOMRect;
    } | null>(null);
  const current = createTimelineState({
    ...view,
    ...document.settings,
    width,
    time,
  });
  const navigation = useTimelineNavigation({ view:current, locked:navigationLocked||labelsOnly||!active, coordinateElement:ruler, contextKey, seek:seekTimeline, operation });
  const [snapFrames,setSnapFrames]=useState(false);
  const timing = useTimelineRanges({document,schema,view:current,snapFrames,context:`${contextKey}:${time}`,locked:locked||labelsOnly||!active,select:selectInstance,commit:commitTiming,preview:previewTiming});
  const shown = timing.shown===document?(previewDocument??document):timing.shown;
  const pendingMove = timing.move ?? (previewDocument ? previewMove : undefined);
  const rangeMove = pendingMove?.document === document && pendingMove.schema === schema ? pendingMove : undefined;
  const shownAnimation=animationDocument(rangeMove?.document ?? shown,schema), savedAnimation=animationDocument(document,schema);
  const shownRanges=rangeMove?.ranges ?? studioTimeRanges(shown,schema);
  const latest = useRef({ current, operation, locked: navigationLocked });
  latest.current = { current, operation, locked: navigationLocked };
  const [pan]=useState(()=>createTimelinePan(()=>({view:latest.current.current,operation:latest.current.operation,locked:latest.current.locked})));
  const flushPan=()=>{if(pan.pending())flushSync(pan.flush);};
  useLayoutEffect(()=>pan.cancel(),[pan,navigationLocked,contextKey,current.width,current.pixelsPerSecond]);
  useEffect(()=>()=>pan.cancel(),[pan]);
  useTimelineGestures({element:root,coordinates:ruler,view:current,locked:navigationLocked||labelsOnly||!active,operation,pan:pan.delta,beforeZoom:flushPan,contextKey});
  const gestureChanged = useRef(onKeyframeGestureChange);
  gestureChanged.current = onKeyframeGestureChange;
  const clear = () => {
    drag.current = null;
    navigation.cancel();
    setGhost(undefined);
    marquee.cancel();
    if (!keyCommit.isPending()) gestureChanged.current?.(false);
  };
  const keyCommit = useTimelineDragCommit({revision:document.revision,context:contextKey,disabled:locked||labelsOnly||!active,
    clear,error:cause=>setLayerError(cause instanceof Error?cause.message:String(cause))});
  const commitPending = keyCommit.pending;
  const selectedKeySignature=selectedKeys?.length?JSON.stringify(selectedKeys):'';
  const followedSelection=useRef<{selectedKeySignature:string;time:number}>(undefined);
  // Reconnecting an Activity restores its viewport. Only subsequent selection
  // or playhead changes should navigate away from that remembered position.
  useLayoutEffect(()=>{if(followedSelection.current)followedSelection.current={selectedKeySignature,time};},[]);
  useLayoutEffect(()=>{
    const previous=followedSelection.current;
    followedSelection.current={selectedKeySignature,time};
    if(previous?.selectedKeySignature===selectedKeySignature&&previous.time===time)return;
    if(!active||playing||labelsOnly||!selectedKeySignature||!operation||drag.current||keyCommit.isPending())return;
    const pixel=timelineTimeToPixel(current,time),margin=Math.min(24,current.width/2);
    if(pixel<0)operation({type:'scroll',delta:pixel-margin});
    else if(pixel>current.width)operation({type:'scroll',delta:pixel-current.width+margin});
    // A pointer click seeks on release, after selection can open the curve pane.
    // Follow that playhead update too; changing scroll alone stays free.
  },[playing,selectedKeySignature,current.width,time]);
  useLayoutEffect(() => {
    const element = ruler.current;
    if (!active||!element) return;
    const resize = () => {
      if (element.clientWidth > 0) {
        setWidth(element.clientWidth);
        latest.current.operation?.({
          type: "resize",
          width: element.clientWidth,
        });
      }
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [active]);
  useLayoutEffect(() => {
    const scroller = root.current?.closest('.studio-timeline-scroll');
    if (!scroller || !active) return;
    const measure = () => { if (scroller.clientHeight > 0) setViewportHeight(scroller.clientHeight); };
    measure(); const observer = new ResizeObserver(measure); observer.observe(scroller);
    return () => observer.disconnect();
  }, [active]);
  const localHeading=useState(260),[headingWidth,setHeadingWidth]=headingSize??localHeading;
  const allKeys = useMemo(() => {
    const keys = studioKeyframes(shownAnimation, schema);
    return rangeMove ? keys.map(key => rangeMove.instances.has(key.instanceId) ? {...key,time:key.time+rangeMove.delta} : key) : keys;
  }, [shownAnimation, schema, rangeMove]);
  const dragDelta = (active: NonNullable<typeof drag.current>, clientX: number, bypass: boolean) => snapKeyframeDelta(
    (clientX - active.startX) / active.rect.width * active.mapping.width / active.mapping.pixelsPerSecond,
    active.times, active.targets, active.mapping.pixelsPerSecond * active.rect.width / active.mapping.width,
    active.keys.every(key => key.channel === 'time-remap') ? Infinity : active.mapping.duration,
    { bypass, frames: snapFrames ? active.mapping.fps : undefined },
  );
  const search = useLayerSearch(shownAnimation, schema, selectedInstances, time, true);
  const searching = search.result.active;
  const localExpanded=useState<Set<string>>(new Set()),[savedExpanded,setSavedExpanded]=disclosure??localExpanded;
  const [searchDisclosure, setSearchDisclosure] = useState(new Map<string, boolean>());
  useEffect(() => setSearchDisclosure(new Map()), [search.signature]);
  const expanded = useMemo(() => {
    if (!searching) return savedExpanded;
    const next = new Set([...savedExpanded, ...search.result.propertyMatches.keys()]);
    for (const [id, open] of searchDisclosure) { if (open) next.add(id); else next.delete(id); }
    return next;
  }, [searching, savedExpanded, search.result.propertyMatches, searchDisclosure]);
  const clipboard=useSyncExternalStore(keyframeClipboard.subscribe,keyframeClipboard.read,keyframeClipboard.read);
  const [surfaceMenu,setSurfaceMenu]=useState<{x:number;y:number;time:number;instanceId?:string;track?:KeyframeReference}>();
  const [instanceMenu,setInstanceMenu]=useState<InstanceMenuTarget>();
  useEffect(()=>{setSurfaceMenu(undefined);setInstanceMenu(undefined);},[document.revision,contextKey,locked]);
  const [keyMenu,setKeyMenu]=useState<KeyframeMenuTarget>();
  useEffect(()=>setKeyMenu(undefined),[document.revision,contextKey,locked]);
  const [layerError, setLayerError] = useState("");
  const [pendingVisibility, setPendingVisibility] = useState<string>();
  const owners = useMemo(() => compositionInstanceOwners(savedAnimation, schema), [savedAnimation, schema]);
  const curveDisplay = useTimelineCurves({ document:shownAnimation, schema, active:active&&curveMode, contextKey,
    search, hidden:hiddenInstances, owners, selectedInstances, selectedKeys:selectedReferences??[], locked });
  const hiddenSignature=JSON.stringify(hiddenInstances);
  const displayHidden = searching ? emptySelection : hiddenInstances;
  const temporaryInstances = useMemo(() => new Set(searching ? hiddenInstances : []), [searching, hiddenSignature]);
  const structuralRows = useMemo(() => {
    const candidates = timelineRows(shownAnimation, schema, expanded, displayHidden, shownAnimation.layerOrder);
    const displayed=audioResources&&!labelsOnly?candidates.filter(row=>!row.audio):candidates;
    if (!searching) return displayed;
    return displayed.filter(row => search.result.included.has(row.instanceId) && (!row.property ||
      search.result.matches.has(row.instanceId) && (!search.result.propertyMatches.has(row.instanceId) ||
        row.markers.some(marker => search.result.propertyMatches.get(row.instanceId)!.has(keyframeTrackIdentity(marker.members[0]))))));
  }, [shownAnimation, schema, expanded, hiddenSignature, searching, search.result,audioResources,labelsOnly]);
  const navigationKeys = navigationKeyframes(allKeys.filter(key => searching
    ? search.result.matches.has(key.instanceId) && (!search.result.propertyMatches.has(key.instanceId) || search.result.propertyMatches.get(key.instanceId)!.has(keyframeTrackIdentity(key)))
    : !hiddenInstances.includes(key.instanceId)), (selectedInstances.length ? [] : selectedReferences ?? allKeys.filter(key => selectedKeys?.includes(key.keyframeId))), selectedInstances, current.duration);
  const canToggleMuted=Boolean(toggleMuted);
  const virtualRows=useVirtualTimelineRows(structuralRows,retimeInstances,labelsOnly);
  const linked=useLinkedVideo({document:shownAnimation,owners,rows:virtualRows.element});
  const linkedRange=linked.video?shownRanges.get(linked.video):undefined;
  const timingLock=useMemo(()=>(id:string)=>timingLockReason(document,schema,id),[document,schema]);
  const keyframed=useMemo(()=>new Set(allKeys.map(key=>key.instanceId)),[allKeys]);
  const [curveReveal,setCurveReveal]=useState<{contextKey?:string;target:NonNullable<typeof revealTarget>}>();
  useEffect(()=>{if(!curveMode)setCurveReveal(undefined);},[curveMode]);
  const target=curveMode&&curveReveal&&curveReveal.contextKey===contextKey?curveReveal.target:revealTarget;
  const appliedReveal=useRef<typeof target>(undefined);
  useLayoutEffect(()=>{
    if(!active||labelsOnly||!target||appliedReveal.current===target)return;
    const track=target.parameter!==undefined||target.channel==='time-remap';
    if(track&&!expanded.has(target.instanceId)){
      setSavedExpanded(previous=>new Set([...previous,target.instanceId]));
      if(searching)setSearchDisclosure(previous=>new Map(previous).set(target.instanceId,true));
      return;
    }
    const property=track?structuralRows.find(row=>row.instanceId===target.instanceId&&row.property&&row.markers.some(marker=>marker.members.some(key=>
      (key.channel??'parameter')===(target.channel??'parameter')&&(target.channel==='time-remap'||key.parameter===target.parameter)&&key.effectId===target.effectId&&key.name===target.name))):undefined;
    if(!virtualRows.reveal(property?.id??target.instanceId,target.nearest))return;
    appliedReveal.current=target;
    if(target.centerTime!==false)operation?.({type:'scroll',delta:timelineTimeToPixel(current,time)-current.width/2});
  },[active,labelsOnly,target,expanded,searching,virtualRows.reveal,structuralRows]);
  const visibleRows=useMemo(()=>new Set(virtualRows.indexes),[virtualRows.indexes]);
  const audioRows=useMemo(()=>new Map<string,TimelineRow>(),[structuralRows]);
  const previousRows=useRef<readonly TimelineRow[]|undefined>(undefined);
  const rows=useMemo(()=>{
    const next=structuralRows.map((row,index)=>{
      if(!row.audio||row.property||!visibleRows.has(index))return row;
      const mute=audioMuteState(shown,schema,row.instanceId,time),muted=mute?.muted,muteReadOnly=!canToggleMuted||!mute||mute.readOnly;
      const cached=audioRows.get(row.id);
      if(cached&&cached.muted===muted&&cached.muteReadOnly===muteReadOnly)return cached;
      const result={...row,muted,muteReadOnly};audioRows.set(row.id,result);return result;
    });
    if(previousRows.current?.length===next.length&&next.every((row,index)=>row===previousRows.current![index]))return previousRows.current;
    previousRows.current=next;return next;
  },[structuralRows,shown,schema,time,canToggleMuted,visibleRows,audioRows]);
  const [layerDrag, setLayerDrag] = useState<{source: string; target?: string; blocked?: boolean}>();
  const reorderDrag = useRef<{source: string; pointer: number; revision: number; context?: string; target?: string} | null>(null);
  const [pendingOrder, setPendingOrder] = useState(false);
  const clearOrder = () => { reorderDrag.current=null;setLayerDrag(undefined); };
  useEffect(clearOrder,[document.revision,contextKey,locked]);
  useEffect(()=>{const cancel=(event:KeyboardEvent)=>{ if (!inStudioScope(studioScope, event)) return;if(event.key==='Escape')clearOrder();};window.addEventListener('keydown',cancel);window.addEventListener('blur',clearOrder);return()=>{window.removeEventListener('keydown',cancel);window.removeEventListener('blur',clearOrder);};},[]);
  const canReorder = (source: string, target: string) => source !== target && owners.has(source) && owners.has(target) && owners.get(source) === owners.get(target) && (document.instances[source].componentId==='mh.text') === (document.instances[target].componentId==='mh.text');
  const belongsToGroup = (id: string, group = layerDrag?.source) => {
    for (let current: string | undefined = id; current; current = owners.get(current))
      if (current === group) return true;
    return false;
  };
  const dropAfter = Boolean(layerDrag?.target && rows.findIndex(row=>row.instanceId===layerDrag.source) < rows.findIndex(row=>row.instanceId===layerDrag.target));
  const dropLineRow = layerDrag?.target ? (dropAfter
    ? rows.findLast(row=>belongsToGroup(row.instanceId,layerDrag.target))?.id
    : rows.find(row=>row.instanceId===layerDrag.target)?.id) : undefined;
  const commitOrder = (source:string,target:string,revision:number) => {
    if(!reorder||locked||pendingOrder||!canReorder(source,target))return;
    setPendingOrder(true);setLayerError("");
    void reorder(source,target,revision).catch(cause=>setLayerError(cause instanceof Error?cause.message:String(cause))).finally(()=>setPendingOrder(false));
  };
  const axis=timelineAxis(current),grid=axis.spacing;
  const { seekAt, keyNavigation } = navigation;
  const selectedKeyIds=useMemo(()=>new Set(selectedKeys),[selectedKeySignature]);
  const geometry=useMemo(()=>({width:current.width,scroll:current.scroll,pixelsPerSecond:current.pixelsPerSecond}),[current.width,current.scroll,current.pixelsPerSecond]);
  const movableInstances=useMemo(()=>{
    const siblings=new Map<string,string[]>();
    for(const row of rows){
      if(row.property||!owners.has(row.instanceId))continue;
      const owner=owners.get(row.instanceId)!;
      const group=siblings.get(owner)??[];group.push(row.instanceId);siblings.set(owner,group);
    }
    return new Set([...siblings.values()].filter(group=>group.length>1).flat());
  },[rows,owners]);
  const canMoveInstance=(instanceId:string)=>movableInstances.has(instanceId);
  // Rows depend on display state. All gestures use one port updated only after
  // commit, so time-only renders refresh commands without repainting controls.
  const keyPointer = useTimelinePointerDrag({revision:document.revision,context:contextKey,disabled:locked||labelsOnly||!active,
    cancel:clear,
    move(event) {
      const active = drag.current;
      if (!active) return;
      const delta = dragDelta(active, event.clientX, event.altKey);
      active.time = active.original + delta;
      setGhost({
        id: active.id,
        time: active.time,
        delta,
        ids: active.keys.map((key) => key.keyframeId),
      });
    },
    end(event) {
      const active = drag.current;
      if (!active) return;
      drag.current = null;
      if (Math.abs(event.clientX - active.startX) > 1) {
        // Use release coordinates too: a fast drag may have no final move event.
        const delta = dragDelta(active, event.clientX, event.altKey);
        setGhost({ id: active.id, time: active.original + delta, delta, ids: active.keys.map(key => key.keyframeId) });
        setLayerError('');
        void keyCommit.run(() => moveSelection
          ? moveSelection(active.keys, delta, active.revision)
          : move(active.instanceId, active.parameter!, active.id, active.original + delta), active.revision);
      } else { clear(); seek(active.original); inspectKey?.(active.key); }
    },
  });
  const actions: TimelineRowActions = {
    linkMedia: linked.linkVideo,
    effectOver(event) { if (!locked && dropEffect && event.dataTransfer.types.includes(effectDragType)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } },
    effectDrop(event, instanceId) { if (!event.dataTransfer.types.includes(effectDragType)) return; event.preventDefault(); event.stopPropagation(); if (!locked) dropEffect?.(instanceId, event.dataTransfer.getData(effectDragType)); },
    reorderKey(event, instanceId) { if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return; event.preventDefault(); event.stopPropagation(); const items = rows.filter(item => !item.property && owners.get(item.instanceId) === owners.get(instanceId)), index = items.findIndex(item => item.instanceId === instanceId), target = items[index + (event.key === 'ArrowUp' ? -1 : 1)]; if (target) commitOrder(instanceId, target.instanceId, document.revision); },
    reorderStart(event, instanceId) { const canMove = canMoveInstance(instanceId); if (event.button !== 0 || locked || pendingOrder || !canMove || !reorder) return; event.preventDefault(); event.stopPropagation(); event.currentTarget.focus({ preventScroll: true }); setLayerError(""); reorderDrag.current = { source: instanceId, pointer: event.pointerId, revision: document.revision, context: contextKey }; setLayerDrag({ source: instanceId }); event.currentTarget.setPointerCapture(event.pointerId); },
    reorderMove(event) {
      const active = reorderDrag.current; if (!active || active.pointer !== event.pointerId) return;
      const target = event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-timeline-instance]');
      const id = target && root.current?.contains(target) ? target.dataset.timelineInstance : undefined;
      const allowed = Boolean(id && !target?.dataset.propertyRow && canReorder(active.source, id));
      active.target = allowed ? id : undefined;
      if(id&&id!==active.source&&!allowed)setLayerError(document.instances[active.source].componentId==='mh.text'?'文本暂时只能放在画布顶层；拖到其他自由文本处可调整顺序。':schema.components[document.instances[active.source].componentId].audio?'拖拽只调整顺序。要改变声音归属，请使用右键菜单“更改所属组…”。':'只能拖到同组图层，不能改变所属组');
      else setLayerError('');
      setLayerDrag({ source: active.source, target: active.target, blocked: Boolean(id && id !== active.source && !allowed) });
    },
    reorderEnd(event) { const active = reorderDrag.current; clearOrder(); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); if (active?.target && active.revision === document.revision && active.context === contextKey) commitOrder(active.source, active.target, active.revision); },
    reorderCancel: clearOrder,
    toggleExpanded(instanceId) {
      if (searching) setSearchDisclosure(previous => new Map(previous).set(instanceId, !expanded.has(instanceId)));
      else setSavedExpanded(previous => { const next = new Set(previous); if (next.has(instanceId)) next.delete(instanceId); else next.add(instanceId); return next; });
    },
    addToTimeline: onTimelineDisplay ? id => onTimelineDisplay(id, true) : undefined,
    selectInstance,
    clearSelection:()=>selectMarquee?.({instances:[],markers:[],keys:[]}),
    toggleSolo,toggleMuted,
    toggleVisible(instanceId) { if (!setVisible) return; const instance = document.instances[instanceId]; setPendingVisibility(instanceId); setLayerError(""); void setVisible(instanceId, instance.visible === false, document.revision).catch(cause => setLayerError(cause instanceof Error ? cause.message : String(cause))).finally(() => setPendingVisibility(undefined)); },
    laneStart(event, instanceId) {
      if (
        !locked &&
        event.button === 0 &&
        event.target === event.currentTarget
      ) {
        selectMarquee?.({instances:[],markers:[],keys:[]});
        seekAt(event.clientX);
      }
    },
    toggleCurve: onToggleCurveMode,
    markerMenu(event, marker) { event.currentTarget.focus({preventScroll:true}); event.preventDefault(); event.stopPropagation(); if (locked || keyCommit.isPending()) return; const keys = marker.members.every(key => selectedReferences?selectedReferences.some(ref=>sameKeyframe(ref,key)&&ref.occurrenceTime===key.occurrenceTime):selectedKeys?.includes(key.keyframeId)) ? (selectedReferences??allKeys.filter(key => selectedKeys?.includes(key.keyframeId))) : resolveCompositionKeyframeSelection(document, { keys: marker.members }, schema); selectKeys?.(keys, false); setKeyMenu({ x: event.clientX, y: event.clientY, keys }); },
    markerKey(event, marker, position) {
      const reference = marker.members[0];
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (marker.members.length > 1) selectKeys?.(marker.members, event.shiftKey || event.ctrlKey || event.metaKey); else selectKey?.(reference, event.shiftKey || event.ctrlKey || event.metaKey);
        seek(reference.occurrenceTime??position);
        inspectKey?.(reference);
      }
    },
    markerStart(event, instanceId, marker, position) {
      const reference = marker.members[0], frame = { id: reference.keyframeId };
      if (locked || drag.current || keyCommit.isPending() || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.focus({ preventScroll: true });
      const lane = event.currentTarget.parentElement!;
      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
      const markerSelected = marker.members.every(key => selectedReferences?selectedReferences.some(ref=>sameKeyframe(ref,key)&&ref.occurrenceTime===key.occurrenceTime):selectedKeys?.includes(key.keyframeId));
      const selectMarker = () => {
        if (marker.members.length > 1) {
          if (additive && markerSelected) selectKeys?.(allKeys.filter(key => selectedKeys?.includes(key.keyframeId) && !marker.members.some(member => member.keyframeId === key.keyframeId)), false);
          else selectKeys?.(marker.members, additive);
        }
        else selectKey?.(reference, additive);
      };
      if (additive) { selectMarker(); if(!markerSelected)inspectKey?.(reference); return; }
      const keys = markerSelected
        ? (selectedReferences??allKeys.filter(key => selectedKeys?.includes(key.keyframeId))).map(key=>marker.members.find(member=>member.keyframeId===key.keyframeId)??key)
        : resolveCompositionKeyframeSelection(document, { keys: marker.members }, schema);
      gestureChanged.current?.(true);
      if (!markerSelected) selectMarker();
      else selectKeys?.(keys,false);
      const times = keys.map(
        (key) =>
          key.occurrenceTime??allKeys.find(
            (item) => item.keyframeId === key.keyframeId,
          )!.time,
      );
      drag.current = {
        keys,
        key: reference,
        times,
        targets: keyframeSnapTargets(allKeys, keys, shownRanges.values(), time, current.duration),
        revision: document.revision,
        instanceId,
        parameter: reference.parameter,
        id: frame.id,
        startX: event.clientX,
        time: reference.occurrenceTime??position,
        original: reference.occurrenceTime??position,
        mapping: current,
        rect: lane.getBoundingClientRect(),
      };
      setGhost({
        id: frame.id,
        time: position,
        delta: 0,
        ids: keys.map((key) => key.keyframeId),
      });
      keyPointer.start(event, root.current ?? event.currentTarget);
      seek(time);
    },
    ranges: timing.handlers,
  };
  const rowPorts=useRef(actions);
  useLayoutEffect(()=>{rowPorts.current=actions;});
  const markerData=studioMarkerData(document,schema).markers;
  const visibleMarkerInstances=useMemo(()=>new Set(rows.filter(row=>!row.property).map(row=>row.instanceId)),[rows]);
  const renderVisibleMarkers=useMemo(()=>renderInstanceMarkers?((id:string,view:TimelineGeometry)=>renderInstanceMarkers(id,view,visibleMarkerInstances,searching)):undefined,[renderInstanceMarkers,visibleMarkerInstances,searching]);
  const marquee=useTimelineMarquee({root,disabled:locked||labelsOnly||curveMode||!active||aiMarkers?.active||timing.active||Boolean(previewDocument),contextKey:JSON.stringify([document.revision,contextKey]),
    selection:{instances:[...selectedInstances],markers:selectedMarkers,keys:[...(selectedReferences??allKeys.filter(key=>selectedKeys?.includes(key.keyframeId)))]},
    canStart:event=>{const target=event.target as Element;return !isTimelineSelectionInput(target)&&Boolean(target.closest('.studio-timeline-rows,.studio-time-marker-lane'));},
    start:()=>{root.current?.focus({preventScroll:true});beginMarquee?.();},
    click:(event,target,additive)=>{if(!additive)selectMarquee?.({instances:[],markers:[],keys:[]});if(!target.closest('.studio-timeline-track-heading'))seekAt(event.clientX);},
    hit:box=>{
      const rulerRect=ruler.current!.getBoundingClientRect(),rowRect=virtualRows.element.current!.getBoundingClientRect();
      const scale=rowRect.width/(virtualRows.element.current!.clientWidth||rowRect.width||1),items:TimelineSelectable[]=[];
      const markerRows=new Map<string,{y:number;height:number}>();
      rows.forEach((row,index)=>{
        const height=(virtualRows.offsets[index+1]-virtualRows.offsets[index])*scale,y=rowRect.top+virtualRows.offsets[index]*scale;
        if(!row.property)markerRows.set(row.instanceId,{y,height:19*scale});
        if(y>box.y+box.height||y+height<box.y)return;
        if(!row.property){const range=shownRanges.get(row.instanceId);if(range){for(const interval of range.intervals??[range]){const bounds=timelineRangeBounds(current,rulerRect,interval.start,interval.end,y+6*scale,34*scale);if(bounds)items.push({kind:'instance',id:row.instanceId,bounds});}}}
        // Existing property-track marquee continues to select keys. Summary
        // glyphs keep their own click/drag behavior rather than selecting twice.
        if(row.property||!selectMarquee)for(const marker of row.markers){const pixel=timelineTimeToPixel(current,marker.time);if(pixel<0||pixel>current.width)continue;items.push({kind:'key',keys:marker.members,bounds:{x:rulerRect.left+pixel*rulerRect.width/current.width-6*scale,y:y+height/2-6*scale,width:12*scale,height:12*scale}});}
      });
      if(aiMarkers?.showTimeline!==false){
        items.push(...timelineMarkerItems(markerData,current,rulerRect,marker=>marker.start===undefined?undefined:{y:rulerRect.bottom-20*scale,height:18*scale}));
        items.push(...timelineMarkerItems(markerData,current,rulerRect,marker=>{const id=markerTimelineLane(document,marker,displayHidden,visibleMarkerInstances);return id?markerRows.get(id):undefined;}));
      }
      return hitTimelineSelection(box,items);
    },
    commit:selection=>{if(selectMarquee)selectMarquee(selection);else selectKeys?.(selection.keys,false);},
  });
  const displayedInstances=marquee.preview?.instances??selectedInstances;
  const displayedKeys=marquee.preview?new Set(marquee.preview.keys.map(key=>key.keyframeId)):selectedKeyIds;
  // Sounds show their keyframes on their own clips, as layers show theirs on their bars.
  const audioKeyRows=useMemo(()=>new Map(audioResources&&!labelsOnly?timelineRows(shownAnimation,schema,new Set(),[],shownAnimation.layerOrder).filter(row=>row.audio&&!row.property&&row.markers.length).map(row=>[row.instanceId,row]):[]),[shownAnimation,schema,audioResources,labelsOnly]);
  const renderAudioKeys=(id:string,within?:readonly {start:number;end:number}[])=>{const row=audioKeyRows.get(id);return row?<TimelineKeyMarkers row={row} ports={rowPorts} geometry={geometry} ghost={ghost} selectedKeys={displayedKeys} within={within}
    disabled={locked||curveMode||timing.pending||timing.active||Boolean(previewDocument)} range={shownRanges.get(id)}
    // A clip move previews against the original keys; shift them with it, as layer bars do.
    timeShift={rangeMove?.instances.has(id)?rangeMove.delta:0}/>:null;};
  return (
    <TimelineSelectionPreview.Provider value={marquee.preview}><PlayheadPosition.Provider value={timelineTimeToPixel(current,time)}><section
      ref={root}
      {...marquee.handlers}
      data-keyframe-interaction="" data-marquee-active={Boolean(marquee.preview)||undefined}
      onPointerDownCapture={event=>{
        markerClick.current=false;flushPan();virtualRows.pointerStart(event.target);if(!aiMarkers?.active){marquee.handlers.onPointerDownCapture(event);return;}if(locked||event.button!==0||(event.target as Element).closest(markerControls))return;
        const element=event.target as Element,rect=ruler.current?.getBoundingClientRect();if(!rect||!element.closest('.studio-timeline-lane,.studio-retime-controls,[data-timeline-position]'))return;
        const id=element.closest<HTMLElement>('[data-timeline-instance]')?.dataset.timelineInstance;
        const pixel=timelineClientToPixel({width:ruler.current!.clientWidth||current.width},event.clientX,rect);
        const at=Math.max(0,Math.min(current.duration,Math.round((pixel+current.scroll)/current.pixelsPerSecond*current.fps)/current.fps));
        const speed=Boolean(element.closest('.studio-retime-controls'));
        const property=element.closest<HTMLElement>('[data-property-row]')?.querySelector<HTMLElement>('[data-testid]')?.dataset.testid;
        const track=property?rows.find(row=>`timeline-property-${row.id}`===property)?.markers[0]?.members[0]:undefined;
        const target=id?(speed||track?.channel==='time-remap'?{kind:'timing',instanceId:id,channel:'time-remap'} as const:track?.parameter?{kind:'parameter',instanceId:id,parameter:track.parameter,...(track.effectId?{effectId:track.effectId,name:track.name}:{})} as const:{kind:'instance',instanceId:id} as const):undefined;
        markerClick.current=true;event.preventDefault();event.stopPropagation();void aiMarkers.add({time:at,target},new DOMRect(event.clientX,event.clientY,1,1));
      }}
      onClickCapture={event=>{const element=event.target as Element;if((aiMarkers?.active||markerClick.current)&&event.currentTarget.contains(element)&&element.closest('.studio-timeline-lane,.studio-retime-controls,[data-timeline-position]')&&!element.closest(markerControls)){markerClick.current=false;event.preventDefault();event.stopPropagation();}else marquee.handlers.onClickCapture(event);}}
      onPointerUpCapture={event=>{virtualRows.pointerEnd();marquee.handlers.onPointerUpCapture(event);}}
      onPointerCancelCapture={()=>{virtualRows.pointerEnd();marquee.cancel();}}
      onKeyDownCapture={flushPan}
      tabIndex={-1}
      onContextMenu={event=>{
        if(event.defaultPrevented||(!active&&!labelsOnly))return;
        const element=event.target as Element;if(!element.closest)return;
        const rowElement=element.closest<HTMLElement>('[data-timeline-instance]'),id=rowElement?.dataset.timelineInstance;
        event.preventDefault();event.stopPropagation();root.current?.focus({preventScroll:true});setKeyMenu(undefined);setSurfaceMenu(undefined);setInstanceMenu(undefined);
        if(id&&(element.closest('.studio-timeline-track-heading')||element.closest('.studio-time-range,.studio-audio-clip'))){
          const ids=selectedInstances.includes(id)?selectedInstances:[id];if(!selectedInstances.includes(id))selectInstance?.(id);
          const rect=ruler.current?.getBoundingClientRect();let at=rect&&element.closest('.studio-time-range,.studio-audio-clip')?Math.max(0,Math.min(current.duration,(timelineClientToPixel({width:ruler.current!.clientWidth||current.width},event.clientX,rect)+current.scroll)/current.pixelsPerSecond)):undefined;
          if(at!==undefined&&snapFrames)at=Math.min(current.duration,Math.round(at*current.fps)/current.fps);
          setInstanceMenu({x:event.clientX,y:event.clientY,id,ids,at});return;
        }
        if(labelsOnly)return;
        const rect=ruler.current?.getBoundingClientRect();if(!rect)return;
        const pixel=timelineClientToPixel({width:ruler.current!.clientWidth||current.width},event.clientX,rect);
        let at=Math.max(0,Math.min(current.duration,(pixel+current.scroll)/current.pixelsPerSecond));if(snapFrames)at=Math.min(current.duration,Math.round(at*current.fps)/current.fps);
        const property=element.closest<HTMLElement>('[data-property-row]')?.querySelector<HTMLElement>('[data-testid]')?.dataset.testid;
        const row=property?rows.find(item=>`timeline-property-${item.id}`===property):undefined;
        setSurfaceMenu({x:event.clientX,y:event.clientY,time:at,instanceId:id,track:row?.markers[0]?.members[0]});
      }}
      aria-label="Timeline"
      className="studio-timeline" data-labels-only={labelsOnly||undefined}
      data-curve-mode={curveMode||undefined}
      style={{"--timeline-heading-width":`${headingWidth}px`,"--timeline-viewport-height":`${viewportHeight}px`} as CSSProperties}
      data-gesture-active={ghost || timing.active ? "true" : "false"}
      aria-busy={commitPending || undefined}
    >
      {layerDrag && <p className="studio-layer-drag-status" role="status" data-blocked={layerDrag.blocked||undefined}>{text(layerDrag.blocked?layerError||"只能拖到同组图层，不能改变所属组":"拖到高亮图层调整前后顺序；Esc 取消")}</p>}
      {timing.error&&<p role="alert" className="studio-field-error">{text(timing.error)}</p>}
      {timing.notice&&document.instances[timing.notice]&&(()=>{const lock=timingLockReason(document,schema,timing.notice);return <p role="status" className="studio-layer-drag-status studio-timing-lock-notice" data-telemetry-id="timeline.timing-lock.dismiss" onClick={timing.dismissNotice}>{text(lock.message,lock.values)}</p>;})()}
      {layerError&&<p role="alert" className="studio-field-error">{text(layerError)}</p>}
      <div className="studio-timeline-track-area">
      <div className="studio-timeline-ruler-row">
        <div className="studio-timeline-heading studio-timeline-label-resizer">
          <span>{text(curveMode||labelsOnly?"图层 / 曲线":audioResources?"画面 / 素材":"图层 / 关键帧")}</span>
          <InfoHelp label={text("图层显示说明")} description={[text("点击名称选中图层，点击箭头展开关键帧。"), text("拖动横条移动时间，拖动两端调整时长。")]}>{!labelsOnly&&<label className="studio-timeline-snap-option"><input data-telemetry-id="timeline.snap-frames" type="checkbox" checked={snapFrames} disabled={locked} onChange={event=>setSnapFrames(event.target.checked)}/>{text("吸附到视频帧")}</label>}</InfoHelp>
          <LayerSearchTools search={search} properties/>
          <KeyframeNavigation keys={navigationKeys} time={time} locked={locked || commitPending} jump={(at, keys) => { if(navigateKeys)navigateKeys(keys);else selectKeys?.(keys, false); seek(at); }} add={canAddKeysAt?.() ? () => addKeysAt?.(time) : undefined}/>
          <PanelDivider axis="x" direction={1} value={headingWidth} min={180} max={Math.max(180,width+headingWidth-240)} resetValue={260} onReset={()=>setHeadingWidth(260)} onChange={setHeadingWidth} label={text("调整图层关键帧详情宽度")}/>
        </div>
        <div className="studio-timeline-ruler-wrap">
        <TimelineRuler
          ref={labelsOnly?undefined:ruler}
          className="studio-timeline-ruler studio-time-ruler"
          data-timeline-position=""
          role="slider"
          data-telemetry-id="timeline.ruler"
          aria-label="Timeline position"
          aria-valuemin={0}
          aria-valuemax={document.settings.duration}
          aria-valuenow={time}
          aria-valuetext={text("{0} 秒", [time.toFixed(3)])}
          aria-disabled={locked}
          tabIndex={locked ? -1 : 0}
          onKeyDown={keyNavigation}
          {...navigation.scrubHandlers}
        >
          <TimelineRulerTicks {...axis} scroll={current.scroll} duration={current.duration}/>
          <TimelinePlayhead variant="cap" data-timeline-playhead="" x={timelineTimeToPixel(current,time)}/>
        </TimelineRuler>
        {!labelsOnly&&linked.video&&linkedRange&&!linked.rowShown&&(()=>{const names=compositionInstanceNames(shownAnimation,schema);
          return <LinkedVideoBand range={linkedRange} view={current} pressed={linked.pressed} direction={linked.direction}
            label={linked.direction==='video'?names.get(linked.video)??linked.video:linked.sounds.map(id=>names.get(id)??id).join('、')}/>;})()}
        {!labelsOnly&&renderMarkers?.(geometry,visibleMarkerInstances)}
        </div>
      </div>

      <div className="studio-timeline-surfaces"><div className="studio-timeline-tracks">
      <div
        ref={virtualRows.element}
        className="studio-timeline-rows" data-keyframe-interaction=""
        onFocusCapture={event=>virtualRows.focus(event.target)}
        onBlurCapture={virtualRows.blur}

      >
        {marquee.overlay}
        <TimelineRowsView indexes={virtualRows.indexes} offsets={virtualRows.offsets} renderRetime={renderRetime} renderAudio={renderAudio} renderInstanceMarkers={renderVisibleMarkers} soloIds={soloIds} rows={rows} document={document} ports={rowPorts} geometry={geometry} grid={grid}
          selectedKeys={displayedKeys} selectedInstances={displayedInstances} expanded={expanded} ghost={ghost}
          temporaryInstances={temporaryInstances} canAddToTimeline={Boolean(onTimelineDisplay)}
          labelsOnly={labelsOnly} curveCheckbox={curveMode?curveDisplay.checkbox:curveCheckbox} curveLegend={curveMode?curveDisplay.legend:curveLegend} owners={owners} movableInstances={movableInstances}
          locked={locked} orderDisabled={pendingOrder||!reorder} visibilityDisabled={Boolean(pendingVisibility)||!setVisible}
          layerDrag={layerDrag} dropLineRow={dropLineRow} dropAfter={dropAfter} ranges={shownRanges} rangeMove={rangeMove}
          rangeDisabled={curveMode||commitPending||timing.pending||Boolean(previewDocument&&!timing.active)||!commitTiming} rangeSelectionDisabled={curveMode||commitPending||timing.pending}
          draggingRange={timing.draggingId} linkedRange={linked.direction==='video'?linked.video:undefined} linkSources={linked.sources} timingLock={timingLock} keysDisabled={curveMode||timing.pending||timing.active||Boolean(previewDocument)}/>
        {!rows.length && (
          <p className="studio-field-description">
            {text(searching ? "没有匹配的图层，试试其他关键词或清除筛选。" : "在图层面板勾选要显示的对象。")}
          </p>
        )}
      </div>
      </div>
      {renderGraph&&<Activity mode={active&&curveMode?'visible':'hidden'}><div className="studio-timeline-curve-surface">
        {renderGraph({view:current,curves:curveDisplay.curves,selection:curveDisplay.selection,snapFrames,revealKey:key=>setCurveReveal({contextKey,target:{...key,nearest:true,centerTime:false}}),
          snapTargets:keys=>keyframeSnapTargets(allKeys,keys,shownRanges.values(),time,current.duration)})}
      </div></Activity>}
      </div>
      {!labelsOnly&&audioResources&&<ProAudioTimeline document={shown} schema={schema} resources={audioResources} composition={composition} geometry={geometry} grid={grid} ranges={shownRanges} handlers={timing.handlers}
        dragging={timing.active||timing.pending} locked={locked||commitPending||timing.pending||Boolean(previewDocument&&!timing.active)||!commitTiming} time={time} selected={selectedInstances} select={selectInstance} renderAudio={renderAudio}
        soloIds={soloIds} toggleSolo={toggleSolo} toggleMuted={toggleMuted} reorder={reorder} commit={commitKeys} revealId={target?.instanceId} hiddenInstances={displayHidden} included={searching?search.result.included:undefined} audioLayout={audioLayout} linkVideo={linked.linkVideo} linkedSounds={linked.sounds} savedLayout={savedAudioLayout}
        selectMany={ids=>selectMarquee?.({instances:ids,markers:[],keys:[]})} keyframed={keyframed} renderKeys={renderAudioKeys}
        renderDetails={id=>{const rows=timelineRows(shownAnimation,schema,new Set([id]),[],shownAnimation.layerOrder).filter(row=>row.instanceId===id&&row.property);return rows.length?<TimelineRowsView rows={rows}
          document={document} ports={rowPorts} geometry={geometry} grid={grid} selectedKeys={displayedKeys} selectedInstances={displayedInstances} expanded={new Set([id])} ghost={ghost}
          labelsOnly={false} owners={owners} movableInstances={movableInstances} locked={locked} orderDisabled={pendingOrder||!reorder} visibilityDisabled={Boolean(pendingVisibility)||!setVisible}
          dropAfter={false} ranges={shownRanges} rangeMove={rangeMove} rangeDisabled={commitPending||timing.pending||!commitTiming} rangeSelectionDisabled={commitPending||timing.pending} keysDisabled={timing.pending||timing.active||Boolean(previewDocument)}
          renderRetime={renderRetime} renderInstanceMarkers={renderVisibleMarkers} soloIds={soloIds} showClips={false}/>:null;}} />}
      {!labelsOnly&&<TimelinePlayheadLayer/>}
      </div>
      <PointerMenu keyframes point={surfaceMenu} close={()=>setSurfaceMenu(undefined)}>
        {surfaceMenu&&<TimelineMenuTime time={surfaceMenu.time} fps={document.settings.fps}/> }
        <DropdownMenuItem data-telemetry-id="timeline.context.1" disabled={locked} onSelect={()=>{seekTimeline(surfaceMenu!.time);setSurfaceMenu(undefined);}}>{text('播放头移到这里')}</DropdownMenuItem>
        <DropdownMenuSeparator/>
        {addMarkerAt&&<DropdownMenuItem data-telemetry-id="timeline.context.2" disabled={locked||!addMarkerAt} onSelect={()=>{if(aiMarkers){const ref=surfaceMenu!.track;void aiMarkers.add({time:surfaceMenu!.time,target:ref?.parameter?{kind:'parameter',instanceId:ref.instanceId,parameter:ref.parameter,...(ref.effectId?{effectId:ref.effectId,name:ref.name}: {})}:surfaceMenu!.instanceId?{kind:'instance',instanceId:surfaceMenu!.instanceId}:undefined},new DOMRect(surfaceMenu!.x,surfaceMenu!.y,1,1));}else addMarkerAt?.(surfaceMenu!.time);setSurfaceMenu(undefined);}}>{text('在此处添加 AI 标记')}</DropdownMenuItem>}
        <DropdownMenuItem data-telemetry-id="timeline.context.3" disabled={locked||!addKeysAt||!canAddKeysAt?.(surfaceMenu?.instanceId,surfaceMenu?.track)} title={text('首个关键帧请在属性面板点击菱形；之后选择已有动画的图层或关键帧')} onSelect={()=>{addKeysAt?.(surfaceMenu!.time,surfaceMenu?.instanceId,surfaceMenu?.track);setSurfaceMenu(undefined);}}>{text('在此处添加关键帧')}</DropdownMenuItem>
        <DropdownMenuItem data-telemetry-id="timeline.context.4" disabled={locked||commitPending||!commitKeys||!clipboard||!keyframeClipboard.canPaste(document,schema)} onSelect={()=>{const at=surfaceMenu!.time;setSurfaceMenu(undefined);try{const operations=keyframeClipboard.pasteOperations(document,schema,at);void keyCommit.run(()=>commitKeys!(operations,document.revision));}catch(cause){setLayerError(String(cause));}}}>{text('在此处粘贴关键帧')}</DropdownMenuItem>
      </PointerMenu>
      <InstanceContextMenu keyframePaste={commitKeys?{enabled:!commitPending&&keyframeClipboard.canPaste(document,schema),operations:at=>keyframeClipboard.pasteOperations(document,schema,at)}:undefined} retimeInstances={retimeInstances} openRetime={openRetime} addMarkerAt={addMarkerAt} addKeysAt={addKeysAt} canAddKeys={id=>Boolean(canAddKeysAt?.(id))} target={instanceMenu} close={()=>setInstanceMenu(undefined)} document={document} schema={schema} time={time} locked={locked||!commitKeys} select={ids=>{if(ids[0])selectInstance?.(ids[0]);}} commit={async(ops,revision)=>{await commitKeys?.(ops,revision);}} toggleSolo={toggleSolo} soloIds={soloIds}/>
      <KeyframeContextMenu target={keyMenu} close={()=>setKeyMenu(undefined)} document={document} schema={schema} time={time} locked={locked||commitPending||!commitKeys} edit={editKeys} curves={onToggleCurveMode} commit={async operations=>{if(!commitKeys||keyCommit.isPending())throw new Error('编辑操作正在进行，请稍后重试。');await keyCommit.run(()=>commitKeys(operations,document.revision));}}/>
      <TimelineScrollbar width={width} contentWidth={current.duration*current.pixelsPerSecond} scroll={current.scroll} locked={locked} nativeCommit={pan.nativeCommit(current.scroll)}
        onScrollOffset={(offset,readNative)=>pan.offset(offset,readNative)} />
    </section></PlayheadPosition.Provider></TimelineSelectionPreview.Provider>
  );
}
