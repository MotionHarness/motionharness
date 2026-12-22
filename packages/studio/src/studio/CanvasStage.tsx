import { useStudioScope, inStudioScope } from './scope.js';
import { useWorkScene } from './work-runtime.js';
import { useStudioI18n } from "../lib/i18n.js";
import { StudioChrome } from "../lib/theme.js";
import { basicBindings, evaluatedBasicTransform, basicTransformEdits } from './basic-transform.js';
import { applyTransformOffset, basicTransformMatrix, changeBasicAnchor, type BasicTransformValue, type BasicProperty, type TransformOffset } from '@motionharness/sdk/basic-properties';
import { applyCompositionBatch, type CompositionOperation } from '@motionharness/core/composition-commands';
import { CanvasGate, ViewportControls } from "../components/canvas/ViewportControls.js";
import { Viewport3DOverlay } from "../components/canvas/Viewport3DOverlay.js";
import { dollyPose, movePose, orbitPose, panPose, type CameraTrailSample, type View3DAxis } from "./viewport-3d.js";
import type { Viewport3DCameraReport, Viewport3DPose } from "@motionharness/sdk/standard";
import { CanvasContextMenu } from '../components/canvas/CanvasContextMenu.js';
import { canvasElementOwner, canvasHits, canvasHitInstances, canvasOwnerSelector, canvasTransformTarget, type CanvasHit, type CanvasMenuTarget } from './canvas-menu.js';
import {useAiMarkers,type MarkerLocation} from './ai-markers.js';
import {useProWorkflow} from '../components/workspace/pro-workflow-context.js';
import {CanvasMarkers} from '../components/markers/deferred.js';
import {MarkerRegion} from '../components/markers/MarkerRegion.js';
import {createCanvasMarkerPicker,isCanvasOverlay} from './canvas-marker-picker.js';
import {blurLeftPage} from './window-blur.js';
import type {MarkerAnchor} from '@motionharness/sdk';
import {viewportSafeArea,viewportToProject,type ViewInsets} from './viewport.js';
import { SelectionOverlay } from "./SelectionOverlay.js";
import type { GeometryValue } from "@motionharness/sdk/geometry";
import {
  moveGeometry,
  scaleGeometry,
  geometryPivotOffset,
  resizeGeometryCorner,
} from "./geometry-gesture.js";
import { useViewportGestures } from "./useViewportGestures.js";
import { createPortal } from "react-dom";
import { useStageControlsSlot } from "../components/workspace/stage-slot.js";
import { useCanvasDrillSelection } from './useCanvasDrillSelection.js';

import type { ViewportState, ViewportOperation } from "./viewport.js";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type { CompositionSchema, TransformValue } from "@motionharness/sdk";
import type { CompositionDocument } from "@motionharness/core/composition";
import {
  editCompositionParameter,
  evaluateInstanceValues,
  instanceLocalTime,
} from "@motionharness/core/composition";
import {
  inverseLinear,
  gestureDisabledReason,
  assertLayerGeometry,
  parentInverse,
  vector,
  layoutSize,
  layerTransformOffset,
  type LinearMatrix,
} from "./canvas-geometry.js";

export interface CanvasEdit {
  operations?:CompositionOperation[];
  instanceId: string;
  parameter: string;
  value: TransformValue;
  time: number;
  expectedRevision: number;
  expectedBuildId: string;
}
interface Gesture {
  basic?:Partial<Record<BasicProperty,string>>;
  offset?:TransformOffset;
  bounds?:{width:number;height:number};
  geometry?: boolean;
  corner?: { x: 0 | 1; y: 0 | 1 };
  pointer: number;
  target: HTMLElement;
  instanceId: string;
  parameter: string;
  origin: TransformValue;
  value: TransformValue;
  base: CompositionDocument;
  time: number;
  buildId: string;
  x: number;
  y: number;
  centerX: number;
  centerY: number;
  radius: number;
  angle: number;
  rotation: number;
  inverse: LinearMatrix;
  mode: "move" | "scale" | "rotate" | "resize" | "anchor";
}
const EMPTY_SELECTION: readonly string[] = [];
export function CanvasStage({
  document,
  schema,
  time,
  buildId,
  pause,
  commit,
  reportError,
  children,
  selectedInstances,
  onSelect,
  onReadonly,
  viewport,
  onViewportChange,
  onFit,
  onRevealInstance,
  onDuplicateInstances,
  onDeleteInstances,
  onDraftChange,
  stageSize,
  editable = true,
  transforms = true,
  locked = false,
  selectionSuspended = false,
  annotationTime,
  playing=false,
  markerDraft,
  previewSettings,
  view3d,
}: {
  document: CompositionDocument;
  schema: CompositionSchema;
  time: number;
  buildId: string;
  pause(): void;
  commit(edit: CanvasEdit): Promise<void>;
  reportError(message: string): void;
  editable?: boolean;
  transforms?: boolean;
  locked?: boolean;
  selectionSuspended?: boolean;
  annotationTime?:number;
  playing?:boolean;
  markerDraft?:{anchor?:MarkerAnchor;color:string};
  previewSettings?: ReactNode;
  view3d?: {
    supported: boolean;
    active: boolean;
    pose?: Viewport3DPose;
    authored?: Viewport3DCameraReport;
    trail: readonly CameraTrailSample[];
    showTrajectory: boolean;
    onEnter(): void;
    onReset(): void;
    onChange(pose: Viewport3DPose): void;
    onToggleTrajectory(): void;
    onSnapAxis(axis: View3DAxis): void;
    onSendToAgent?(): void;
  };
  stageSize?: { width: number; height: number; insets?: ViewInsets };
  onDraftChange?(active: boolean): void;
  selectedInstances?: readonly string[];
  onSelect?(instances: string[]): void;
  onReadonly?(notice: { reason: string; prompt: string } | null): void;
  viewport?: ViewportState;
  onViewportChange?(operation: ViewportOperation): void;
  onFit?(): void;
  onRevealInstance?(id:string): void;
  onDuplicateInstances?(ids:readonly string[]): void | Promise<void>;
  onDeleteInstances?(ids:readonly string[]): void | Promise<void>;
  children(document: CompositionDocument, draft: boolean): ReactNode;
}) {
  const {text}=useStudioI18n();
  const studioScope = useStudioScope();
  const scene = useWorkScene();
  const aiMarkers=useAiMarkers();
  const proWorkflow=useProWorkflow();
  const markerClick=useRef(false);
  const [hand, setHand] = useState(false);
  const mode: Gesture["mode"] = "move";
  const [draft, setDraft] = useState<CompositionDocument>();
  const [selected, setSelected] = useState<string>();
  const [menu, setMenu] = useState<CanvasMenuTarget>();
  useEffect(()=>setMenu(undefined),[document.revision,buildId,time,editable,locked]);
  useEffect(() => {
    onDraftChange?.(Boolean(draft));
  }, [draft, onDraftChange]);
  const gesture = useRef<Gesture | null>(null);
  const blockedDrag = useRef<{pointer:number;x:number;y:number;error:string} | null>(null);
  const pending = useRef(false);
  const stage = useRef<HTMLDivElement>(null);
  const [markerSelection,setMarkerSelection]=useState<MarkerAnchor>();
  const [markerPicker]=useState(()=>createCanvasMarkerPicker(setMarkerSelection));
  const hasMarkers=Boolean(aiMarkers);
  useEffect(()=>{if(hasMarkers)markerPicker.cancel();},[hasMarkers,buildId,document.revision,annotationTime,locked,aiMarkers?.active,viewport]);
  useEffect(()=>{if(!hasMarkers)return;const cancel=()=>markerPicker.cancel();const blur=(event:Event)=>{if(blurLeftPage(event))cancel();};const key=(event:KeyboardEvent)=>{if(event.key==='Escape')cancel();};window.addEventListener('blur',blur);window.addEventListener('keydown',key);return()=>{window.removeEventListener('blur',blur);window.removeEventListener('keydown',key);markerPicker.cancel();};},[hasMarkers,markerPicker]);
  const cancel = () => {
    blockedDrag.current = null;
    const active = gesture.current;
    gesture.current = null;
    if (active && stage.current)
      scene.pointerCapture(stage.current, active.pointer, false);
    setDraft(undefined);
  };
  useEffect(() => {
    const active = gesture.current;
    if (
      active &&
      (!editable ||
        active.base.revision !== document.revision ||
        active.time !== time ||
        active.buildId !== buildId)
    ) {
      cancel();
      reportError("Work or playback time changed; canvas gesture cancelled");
    }
  }, [document.revision, time, buildId, editable]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (!inStudioScope(studioScope, event)) return;
      if (event.key === "Escape") cancel();
    };
    const blur = (event: Event) => { if (blurLeftPage(event)) cancel(); };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
    };
  }, []);
  useEffect(() => {
    for (const element of scene.elements<HTMLElement>(stage.current, canvasOwnerSelector)) {
      const owner = canvasElementOwner(element);
      scene.toggleAttribute(
        element,
        "data-mh-selected",
        editable && !element.hasAttribute('data-mh-render-only') &&
          (selectedInstances
            ? owner !== undefined && selectedInstances.includes(owner)
            : element.dataset.mhLayer + ":" + element.dataset.mhParameter ===
              selected),
      );
    }
  }, [selected, selectedInstances, document, time, draft, editable, scene]);
  const pressHit = useRef<{event: PointerEvent; hit?: CanvasHit}>(undefined);
  function pointerHit(root: HTMLElement, event: ReactPointerEvent<HTMLElement>) {
    if (pressHit.current?.event === event.nativeEvent) return pressHit.current.hit;
    const [hit] = canvasHits(scene, root, {x:event.clientX,y:event.clientY}, event.target, document.rootInstanceId);
    pressHit.current = {event:event.nativeEvent, hit};
    return hit;
  }
  function begin(
    event: ReactPointerEvent<HTMLElement>,
    override?: HTMLElement,
    handleMode?: Gesture["mode"],
    corner?: { x: 0 | 1; y: 0 | 1 },
  ) {
    const root = stage.current;
    if (!root || (!override && (isCanvasOverlay(event.target) || !scene.contains(root, event.target as Node)))) return;
    if(proWorkflow?.active&&!proWorkflow.marking)return;
    markerClick.current=false;
    if(aiMarkers?.active&&!locked&&event.button===0){
      markerClick.current=true;
      event.preventDefault();event.stopPropagation();cancel();pause();
      const location=markerLocation(event.clientX,event.clientY,event.target);
      if(location?.anchor)markerPicker.begin(event,{setPointerCapture:id=>scene.pointerCapture(root,id,true),hasPointerCapture:()=>true,releasePointerCapture:id=>scene.pointerCapture(root,id,false)},{...location,anchor:location.anchor});
      return;
    }
    if (!editable || locked || event.button !== 0 || pending.current || gesture.current)
      return;
    const picked = override ? {element:override, owner:canvasElementOwner(override)} : pointerHit(root,event);
    const hit = picked?.element, instanceId = picked?.owner;
    const instance = instanceId ? document.instances[instanceId] : undefined;
    onReadonly?.(null);
    if (instanceId && instance && onSelect && (event.shiftKey || event.metaKey || event.ctrlKey)) {
      const current = selectedInstances ?? [];
      onSelect(current.includes(instanceId) ? current.filter(id => id !== instanceId) : [...current, instanceId]);
      pause();
      event.preventDefault();
      stage.current?.focus({ preventScroll: true });
      return;
    }
    const target = transforms && hit && instanceId ? canvasTransformTarget(hit, instanceId, root) : undefined;
    if (!target) {
      setSelected(undefined);
      if (instanceId && instance) {
        pause();
        reportError('');
        onSelect?.([instanceId]);
        return;
      }
      if (!transforms) { onSelect?.([]); return; }
      if (hit?.closest('[data-mh-readonly]')) {
        onReadonly?.({
          reason: "此元素的变换由代码计算或未开放编辑，不能直接拖动。",
          prompt: "让这个元素的位置可以拖动调整。",
        });
        pause();
        return;
      }
      onSelect?.([]);
      if ((event.target as Element).closest("[data-mh-scene]"))
        onReadonly?.({
          reason: "此图层未开放画布拖动，已开放的参数可在属性面板编辑。",
          prompt: "让这个元素的位置可以拖动调整。",
        });
      return;
    }
    if (!instanceId || !instance) return;
    const geometry = target.hasAttribute("data-mh-geometry");
    const parameter = target.dataset.mhParameter!;
    const basic = target.hasAttribute("data-mh-basic")?basicBindings(document,schema,instanceId):undefined;
    if (
      !basic && schema.components[instance.componentId].parameters[parameter]?.kind !==
        (geometry ? "geometry" : "transform")
    )
      return;
    try {
      const inverse = parentInverse(scene, target),
        bounds = scene.bounds(target);
      const offset = basic?layerTransformOffset(target):undefined;
      const value = basic?applyTransformOffset(evaluatedBasicTransform(document,schema,instanceId,time),offset):evaluateInstanceValues(
        instance,
        schema,
        instanceLocalTime(document, schema, instanceId, time),
      )[parameter] as TransformValue;
      assertLayerGeometry(scene, target, geometry ? { ...value, x: 0, y: 0 } : value);
      const gestureMode = handleMode ?? mode;
      const disabledReason = gestureDisabledReason(inverseLinear(inverse), basicTransformMatrix(value), gestureMode);
      if (disabledReason) throw new Error(disabledReason);
      const basicBounds=layoutSize(scene,target);
      const basicPivot=basic?vector(basicTransformMatrix(value),(value as BasicTransformValue).anchorX-basicBounds.width/2,(value as BasicTransformValue).anchorY-basicBounds.height/2):undefined;
      const pivot = basicPivot?vector(inverseLinear(inverse),basicPivot.x,basicPivot.y):geometry
        ? geometryPivotOffset(
            value as GeometryValue,
            inverse,
            document.settings,
          )
        : { x: 0, y: 0 };
      const centerX = bounds.x + bounds.width / 2 + pivot.x,
        centerY = bounds.y + bounds.height / 2 + pivot.y;
      const delta = vector(
        inverse,
        event.clientX - centerX,
        event.clientY - centerY,
      );
      const radius = Math.hypot(delta.x, delta.y);
      if ((gestureMode === "scale" || gestureMode === "rotate") && radius < 2)
        throw new Error("Drag near the layer edge to scale or rotate");
      gesture.current = {
        basic,offset,bounds:basicBounds,geometry,
        corner,
        pointer: event.pointerId,
        target,
        instanceId,
        parameter,
        origin: { ...value },
        value: { ...value },
        base: document,
        time,
        buildId,
        x: event.clientX,
        y: event.clientY,
        centerX,
        centerY,
        radius,
        angle: Math.atan2(delta.y, delta.x),
        rotation: 0,
        inverse,
        mode: handleMode ?? mode,
      };
      pause();
      setSelected(instanceId + ":" + parameter);
      onSelect?.([instanceId]);
      event.preventDefault();
      stage.current?.focus({ preventScroll: true });
      stage.current && scene.pointerCapture(stage.current, event.pointerId, true);
      reportError("");
    } catch (error) {
      pause();
      setSelected(instanceId + ":" + parameter);
      onSelect?.([instanceId]);
      reportError('');
      blockedDrag.current={pointer:event.pointerId,x:event.clientX,y:event.clientY,error:String(error)};
    }
  }
  function move(event: ReactPointerEvent<HTMLDivElement>) {
    if(markerPicker.active){event.preventDefault();markerPicker.move(event,markerPoint(event.clientX,event.clientY,true));return;}
    const blocked=blockedDrag.current;
    if(blocked?.pointer===event.pointerId && Math.hypot(event.clientX-blocked.x,event.clientY-blocked.y)>4){
      reportError(blocked.error);blockedDrag.current=null;
    }
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    const delta = vector(
      active.inverse,
      event.clientX - active.x,
      event.clientY - active.y,
    );
    const radial = vector(
      active.inverse,
      event.clientX - active.centerX,
      event.clientY - active.centerY,
    );
    let value = { ...active.origin };
    if (active.mode === "move") {
      if (active.geometry)
        value = moveGeometry(
          active.origin as GeometryValue,
          { x: event.clientX - active.x, y: event.clientY - active.y },
          active.inverse,
          active.base.settings,
        );
      else {
        value.x += delta.x;
        value.y += delta.y;
      }
    }
    if (active.mode === "scale") {
      const factor = Math.max(
        0.01,
        Math.min(100, Math.hypot(radial.x, radial.y) / active.radius),
      );
      if (active.geometry)
        value = scaleGeometry(
          active.origin as GeometryValue,
          factor,
          active.base.settings,
        );
      else {
        value.scaleX *= factor;
        value.scaleY *= factor;
      }
    }
    if (active.mode === "resize" && active.geometry && active.corner)
      value = resizeGeometryCorner(
        active.origin as GeometryValue,
        { x: event.clientX - active.x, y: event.clientY - active.y },
        active.inverse,
        active.corner,
        active.base.settings,
      );
    if(active.mode==='anchor'&&active.basic&&active.bounds){
      const origin=active.origin as BasicTransformValue;
      const {x:dx,y:dy}=vector(inverseLinear(basicTransformMatrix(origin)),delta.x,delta.y);
      value=changeBasicAnchor(origin,{x:origin.anchorX+dx,y:origin.anchorY+dy});
    }
    if(active.mode==='resize'&&active.basic&&active.corner&&active.bounds){
      const origin=active.origin as BasicTransformValue;
      const {x:dx,y:dy}=vector(inverseLinear(basicTransformMatrix(origin)),delta.x,delta.y);
      let width=Math.max(.01,active.bounds.width+dx*(active.corner.x?1:-1)),height=Math.max(.01,active.bounds.height+dy*(active.corner.y?1:-1));
      if(origin.aspectLocked){if(Math.abs(width/active.bounds.width-1)>=Math.abs(height/active.bounds.height-1))height=active.bounds.height*width/active.bounds.width;else width=active.bounds.width*height/active.bounds.height;}
      value={...origin,width,height} as BasicTransformValue;
    }
    if (active.mode === "rotate") {
      const angle = Math.atan2(radial.y, radial.x);
      active.rotation += Math.atan2(
        Math.sin(angle - active.angle),
        Math.cos(angle - active.angle),
      );
      active.angle = angle;
      value.rotation += (active.rotation * 180) / Math.PI;
    }
    active.value = value;
    const operations=active.basic?basicTransformEdits(active.instanceId,active.basic,active.origin as BasicTransformValue,value as BasicTransformValue,active.time,active.offset):undefined;
    if(operations&&!operations.length){setDraft(undefined);return;}
    setDraft(
      operations?applyCompositionBatch(active.base,schema,{expectedRevision:active.base.revision,operations}):editCompositionParameter(active.base, schema, {
        instanceId: active.instanceId,
        parameter: active.parameter,
        value,
        time: active.time,
        expectedRevision: active.base.revision,
      }),
    );
  }
  async function finish(event: ReactPointerEvent<HTMLDivElement>) {
    if(markerPicker.active){event.preventDefault();event.stopPropagation();const location=markerPicker.finish(event,markerPoint(event.clientX,event.clientY,true));if(location)await aiMarkers?.add(location,new DOMRect(event.clientX,event.clientY,1,1));return;}
    blockedDrag.current=null;
    const active = gesture.current;
    if (!active || event.pointerId !== active.pointer) return;
    gesture.current = null;
    scene.pointerCapture(event.currentTarget, event.pointerId, false);
    pending.current = true;
    try {
      if (JSON.stringify(active.origin) !== JSON.stringify(active.value))
        await commit({
          operations:active.basic?basicTransformEdits(active.instanceId,active.basic,active.origin as BasicTransformValue,active.value as BasicTransformValue,active.time,active.offset):undefined,
          instanceId: active.instanceId,
          parameter: active.parameter,
          value: active.value,
          time: active.time,
          expectedRevision: active.base.revision,
          expectedBuildId: active.buildId,
        });
    } catch (error) {
      reportError(String(error));
    } finally {
      pending.current = false;
      setDraft(undefined);
    }
  }
  const clearArea = (() => {
    if (!stageSize) return undefined;
    try { return viewportSafeArea(stageSize, stageSize.insets ?? 12); } catch { return undefined; }
  })();
  const fitScale = clearArea
    ? Math.min(clearArea.width / document.settings.width, clearArea.height / document.settings.height)
    : 1;
  function markerPoint(x:number,y:number,clamp=false){
    if(!stage.current)return;
    const bounds=stage.current.getBoundingClientRect(),ratioX=stage.current.clientWidth?bounds.width/stage.current.clientWidth:1,ratioY=stage.current.clientHeight?bounds.height/stage.current.clientHeight:1;
    const point={...viewportToProject(viewport??{x:0,y:0,scale:1},{x:(x-bounds.left)/(ratioX||1),y:(y-bounds.top)/(ratioY||1)})};
    if(clamp){point.x=Math.max(0,Math.min(document.settings.width,point.x));point.y=Math.max(0,Math.min(document.settings.height,point.y));}
    else if(point.x<0||point.y<0||point.x>document.settings.width||point.y>document.settings.height)return;
    return point;
  }
  function markerLocation(x:number,y:number,target:EventTarget|null,hits?:readonly string[]):MarkerLocation|undefined{
    if(!stage.current||annotationTime===undefined)return;
    const point=markerPoint(x,y);
    if(!point)return;
    const id=(hits??canvasHitInstances(scene,stage.current,{x,y},target,document))[0];
    return {time:annotationTime,anchor:point,...(id?{candidateTarget:{kind:'instance',instanceId:id} as const}:{})};
  }
  const zoomLimits = { min: fitScale * 0.5, max: fitScale * 2.5 };
  const fitView=()=>{cancel();onFit?.();};
  const scaleView=(scale:number)=>{
    cancel();
    onViewportChange?.({type:'zoom',scale:fitScale*scale,anchor:clearArea?{x:clearArea.x+clearArea.width/2,y:clearArea.y+clearArea.height/2}:{x:document.settings.width/2,y:document.settings.height/2},limits:zoomLimits});
  };
  const selectFromMenu=(id:string)=>{pause();onReadonly?.(null);onSelect?.([id]);};
  const runMenuEdit=async(action:(ids:readonly string[])=>void|Promise<void>,ids:readonly string[])=>{
    if(pending.current||locked)return;
    pending.current=true;pause();cancel();
    try { await action(ids); } catch(error) { reportError(String(error)); } finally { pending.current=false; }
  };
  const controlsSlot = useStageControlsSlot();
  const [spacePan, setSpacePan] = useState(false);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)) setSpacePan(true);
    };
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') setSpacePan(false); };
    const blur = () => setSpacePan(false);
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true); window.removeEventListener('blur', blur); };
  }, []);
  const viewGestures = useViewportGestures({
    stage,
    viewport,
    change: onViewportChange,
    limits: zoomLimits,
    hand: hand || spacePan,
    enabled: editable || Boolean(aiMarkers?.active),
    cancelEdit: cancel,
  });
  const drillSelection = useCanvasDrillSelection({
    stage, document, selected:selectedInstances ?? EMPTY_SELECTION,
    version:[buildId,document.revision,time,viewport?.x,viewport?.y,viewport?.scale].join(':'),
    enabled:()=>editable&&!locked&&!pending.current&&!hand&&!viewGestures.panning&&!aiMarkers?.active&&!proWorkflow?.active&&Boolean(onSelect),
    select:id=>{cancel();setMenu(undefined);setSelected(undefined);reportError('');selectFromMenu(id);},
  });
  const view3dDrag = useRef<{ pointer: number; mode: 'orbit' | 'pan'; x: number; y: number; moved: boolean } | undefined>(undefined);
  const suppressView3dMenu = useRef(false);
  const view3dRef = useRef(view3d);
  view3dRef.current = view3d;
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      const current = view3dRef.current;
      if (!current?.active || !current.pose || locked || hand || spacePan || aiMarkers?.active || isCanvasOverlay(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      current.onChange(dollyPose(current.pose, event.deltaY));
    };
    const keys = new Set<string>();
    let flyFrame = 0;
    const stopFly = () => { keys.clear(); if (flyFrame) { cancelAnimationFrame(flyFrame); flyFrame = 0; } };
    const stepFly = () => {
      flyFrame = 0;
      const current = view3dRef.current;
      if (!current?.active || !current.pose || !keys.size || locked) return;
      const boost = keys.has('shift') ? 2.4 : 1;
      const f = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0);
      const r = (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0);
      const u = (keys.has('e') ? 1 : 0) - (keys.has('q') ? 1 : 0);
      if (f || r || u) current.onChange(movePose(current.pose, f * 0.35 * boost, r * 0.35 * boost, u * 0.35 * boost));
      flyFrame = requestAnimationFrame(stepFly);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || locked) return;
      if (event.target instanceof Element && event.target.closest('dialog,[role="dialog"],[role="menu"],[role="listbox"],input,textarea,[contenteditable="true"]')) return;
      if (event.key === 'Escape' && view3dRef.current?.active) {
        event.preventDefault();
        stopFly();
        view3dRef.current.onReset();
        return;
      }
      if (view3dRef.current?.active && view3dRef.current.pose) {
        const key = event.key.toLowerCase();
        if (key === 'w' || key === 'a' || key === 's' || key === 'd' || key === 'q' || key === 'e') {
          event.preventDefault();
          keys.add(key);
          if (event.shiftKey) keys.add('shift');
          if (!flyFrame) flyFrame = requestAnimationFrame(stepFly);
        } else if (key === 'shift') {
          keys.add('shift');
        }
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (keys.delete(key) && !keys.size && flyFrame) { cancelAnimationFrame(flyFrame); flyFrame = 0; }
    };
    element.addEventListener('wheel', onWheel, { passive: false, capture: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', stopFly);
    return () => {
      stopFly();
      element.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', stopFly);
    };
  }, [locked, hand, spacePan, aiMarkers?.active]);
  const viewControls = (
      <StudioChrome
        role="toolbar"
        aria-label="Canvas tools"
        data-studio-canvas-tools=""
        className="studio-view-controls"
      >
        {onViewportChange && viewport && (
          <ViewportControls
            scale={viewport.scale / fitScale}
            hand={hand}
            onHand={() => {
              cancel();
              setHand((value) => {
                const next = !value;
                if (next && view3d?.active) view3d.onReset();
                return next;
              });
            }}
            onFit={fitView}
            onScale={scaleView}
            view3dSupported={view3d?.supported}
            view3dActive={view3d?.active}
            onToggleView3D={view3d ? () => {
              cancel();
              if (view3d.active) view3d.onReset();
              else { setHand(false); view3d.onEnter(); }
            } : undefined}
            settings={previewSettings}
          />
        )}
      </StudioChrome>
  );
  return (
    <>
      {controlsSlot ? createPortal(viewControls, controlsSlot) : viewControls}
      <div
        {...viewGestures.handlers}
        tabIndex={0}
        ref={stage}
        data-testid="composition-stage"
        data-ai-marker-active={aiMarkers?.active||undefined}
        data-ai-marker-time={annotationTime}
        data-gesture-active={draft ? "true" : "false"}
        data-selected-layer={selected}
        onPointerDownCapture={event=>{
          if(isCanvasOverlay(event.target)||!scene.contains(event.currentTarget, event.target as Node))return;
          const altOrbit=Boolean(view3d?.supported&&!locked&&(event.altKey&&event.button===0||event.button===1&&!hand&&!spacePan));
          if(altOrbit&&!view3d?.active){setHand(false);view3d?.onEnter();}
          if((view3d?.active||altOrbit)&&!aiMarkers?.active&&!hand&&!spacePan&&!locked){
            if(event.button===0||event.button===1||event.button===2){
              const mode=event.button===2||event.shiftKey?'pan':'orbit';
              view3dDrag.current={pointer:event.pointerId,mode,x:event.clientX,y:event.clientY,moved:false};
              event.currentTarget.setPointerCapture?.(event.pointerId);
              event.preventDefault();
              event.stopPropagation();
              return;
            }
          }
          if(aiMarkers?.active){begin(event);return;}
          drillSelection.onPointerDownCapture(event);
          const root=event.currentTarget;
          viewGestures.handlers.onPointerDownCapture(event,()=>!selectedInstances?.length&&!pointerHit(root,event));
        }}
        onPointerMoveCapture={event=>{
          if(view3dDrag.current&&event.pointerId===view3dDrag.current.pointer&&view3d?.pose){
            const dx=event.clientX-view3dDrag.current.x,dy=event.clientY-view3dDrag.current.y;
            if(Math.hypot(dx,dy)>2)view3dDrag.current.moved=true;
            view3dDrag.current.x=event.clientX;view3dDrag.current.y=event.clientY;
            const width=(viewport?.scale??1)*document.settings.width;
            const height=(viewport?.scale??1)*document.settings.height;
            view3d.onChange(view3dDrag.current.mode==='pan'?panPose(view3d.pose,dx,dy,width,height):orbitPose(view3d.pose,dx,dy,width,height));
            event.stopPropagation();
            return;
          }
          drillSelection.onPointerMoveCapture(event);viewGestures.handlers.onPointerMoveCapture(event);
        }}
        onPointerDown={(event) => { if(!view3d?.active) begin(event); }}
        onClickCapture={event=>{if(isCanvasOverlay(event.target)||!scene.contains(event.currentTarget, event.target as Node))return;if((aiMarkers?.active||markerClick.current)&&!(event.target as Element).closest('[data-time-marker-id]')){markerClick.current=false;drillSelection.reset();event.preventDefault();event.stopPropagation();return;}drillSelection.onClickCapture(event);}}
        onDoubleClick={drillSelection.onDoubleClick}
        onContextMenu={event=>{
          if(suppressView3dMenu.current){suppressView3dMenu.current=false;event.preventDefault();event.stopPropagation();return;}
          if(isCanvasOverlay(event.target))return;
          if(proWorkflow?.active){event.preventDefault();return;}
          drillSelection.reset();
          if((event.target as Element).closest('input,textarea,[contenteditable="true"]')||pending.current||viewGestures.panning||locked)return;
          event.preventDefault();event.stopPropagation();cancel();pause();
          const hits=canvasHitInstances(scene,event.currentTarget,{x:event.clientX,y:event.clientY},event.target,document);
          const selection=hits[0]?(selectedInstances?.includes(hits[0])?[...selectedInstances]:[hits[0]]):[];
          if(hits[0]&&!selectedInstances?.includes(hits[0]))onSelect?.(selection);
          setMenu({x:event.clientX,y:event.clientY,hits,selection,marker:markerLocation(event.clientX,event.clientY,event.target,hits)});
        }}
        onPointerMove={move}
        onPointerUp={(event) => {
          if(view3dDrag.current&&event.pointerId===view3dDrag.current.pointer){
            if(event.button===2&&view3dDrag.current.moved)suppressView3dMenu.current=true;
            if(event.currentTarget.hasPointerCapture?.(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
            view3dDrag.current=undefined;
            return;
          }
          void finish(event);
        }}
        onPointerCancel={()=>{view3dDrag.current=undefined;markerPicker.cancel();drillSelection.reset();cancel();}}
        onLostPointerCapture={() => {
          view3dDrag.current=undefined;
          if(markerPicker.active)markerPicker.cancel();
          viewGestures.handlers.onLostPointerCapture();
          if (gesture.current) {drillSelection.reset();cancel();}
        }}
        style={{
          width: stageSize?.width ?? document.settings.width,
          height: stageSize?.height ?? document.settings.height,
          overflow: "hidden",
          position: "relative",
          background: "transparent",
          touchAction: "none",
          cursor: viewGestures.panning ? "grabbing" : hand ? "grab" : undefined,
          userSelect: "none",
        }}
      >
        <div
          data-mh-viewport
          style={{
            transform: viewport
              ? `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`
              : undefined,
            transformOrigin: "0 0",
            width: document.settings.width,
            height: document.settings.height,
          }}
        >
          {children(draft ?? document, Boolean(draft))}
        </div>
        <SelectionOverlay
          stage={stage}
          label={(element) => {
            const id = canvasElementOwner(element);
            const instance = id ? document.instances[id] : undefined;
            return instance
              ? (schema.components[instance.componentId].parameters[
                  element.dataset.mhParameter ?? ""
                ]?.label ?? instance.componentId)
              : text("选中元素");
          }}
          selection={selectedInstances ?? EMPTY_SELECTION}
          version={JSON.stringify([
            buildId,
            document.revision,
            time,
            viewport,
            stageSize,
            draft,
          ])}
          enabled={editable&&!aiMarkers?.active&&!proWorkflow?.active&&!selectionSuspended}
          handles={transforms}
          onHandle={(event, target, kind, corner) => {
            event.stopPropagation();
            begin(event, target, kind, corner);
          }}
        />
        {aiMarkers&&<CanvasMarkers document={document} time={annotationTime} playing={playing} viewport={viewport??{x:0,y:0,scale:1}}/>}
        <StudioChrome className="studio-canvas-markers" data-studio-canvas-overlay=""><MarkerRegion anchor={markerSelection??markerDraft?.anchor} viewport={viewport??{x:0,y:0,scale:1}} color={markerSelection?aiMarkers?.creationColor??'#169cff':markerDraft?.color??'#169cff'}/></StudioChrome>
        {viewport && <CanvasGate viewport={viewport} settings={document.settings} freeView={Boolean(view3d?.active)} />}
        {viewport && view3d?.active && view3d.pose && (
          <StudioChrome className="studio-canvas-markers" data-studio-canvas-overlay="">
            <Viewport3DOverlay
              viewport={viewport}
              settings={document.settings}
              time={time}
              freePose={view3d.pose}
              authoredCamera={view3d.authored}
              trail={view3d.trail}
              showTrajectory={view3d.showTrajectory}
              onToggleTrajectory={view3d.onToggleTrajectory}
              onReset={view3d.onReset}
              onSendToAgent={view3d.onSendToAgent}
              onSnapAxis={view3d.onSnapAxis}
              onMove={(f, r, u) => { if (view3d.pose) view3d.onChange(movePose(view3d.pose, f, r, u)); }}
              onChangePose={view3d.onChange}
            />
          </StudioChrome>
        )}
      </div>
      <CanvasContextMenu target={locked?undefined:menu} close={()=>setMenu(undefined)} document={document} schema={schema}
        annotate={aiMarkers&&menu?.marker?()=>{void aiMarkers.add(menu.marker!,new DOMRect(menu.x,menu.y,1,1));}:undefined}
        select={onSelect?selectFromMenu:undefined} reveal={onRevealInstance}
        duplicate={onDuplicateInstances?ids=>void runMenuEdit(onDuplicateInstances,ids):undefined}
        remove={onDeleteInstances?ids=>void runMenuEdit(onDeleteInstances,ids):undefined}
        fit={onFit?fitView:undefined} scale={onViewportChange&&viewport?scaleView:undefined}
        reset={onViewportChange?()=>{cancel();onViewportChange({type:'reset'});}:undefined}/>
    </>
  );
}
