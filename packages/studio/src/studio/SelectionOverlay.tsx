import { viewportElements, viewportBounds } from '@motionharness/core/composition-surface';
import { RotateCw } from "lucide-react";
import { useStudioI18n } from "../lib/i18n.js";
import {
  useLayoutEffect,
  useState,
  type RefObject,
  type PointerEvent,
} from "react";
import { Canvas3DTransformError, parentLinear, gestureDisabledReason, vector, layoutSize } from "./canvas-geometry.js";
import {canvasElementOwner,canvasElementVisible,canvasTransformTarget} from './canvas-menu.js';
import {MonitorNotice} from '../components/canvas/MonitorNotice.js';
export interface SelectionOutline {
  element: HTMLElement;
  points: { x: number; y: number }[];
  readonly: boolean;
  restriction?: 'spatial' | 'webgl' | 'surface' | 'computed' | 'unsupported';
  disabled: Partial<Record<"scale" | "rotate" | "resize" | "anchor", string>>;
}
export function SelectionOverlay({
  stage,
  selection,
  version,
  enabled,
  onHandle,
  label,
}: {
  label(element: HTMLElement): string;
  stage: RefObject<HTMLDivElement | null>;
  selection: readonly string[];
  version: string;
  enabled: boolean;
  onHandle(
    event: PointerEvent<HTMLElement>,
    target: HTMLElement,
    kind: "scale" | "rotate" | "resize" | "anchor",
    corner?: { x: 0 | 1; y: 0 | 1 },
  ): void;
}) {
  const {text}=useStudioI18n();
  const [outlines, setOutlines] = useState<SelectionOutline[]>([]);
  useLayoutEffect(() => {
    const root = stage.current;
    if (!root || !enabled || !selection.length) {
      setOutlines(current => current.length ? [] : current);
      return;
    }
    const measure = () => {
      const bounds = root.getBoundingClientRect(),
        cssScale = root.clientWidth ? bounds.width / root.clientWidth : 1;
      const next: SelectionOutline[] = [];
      const elements = viewportElements<HTMLElement>(root, '[data-mh-layer],[data-mh-owner],[data-mh-geometry]');
      const surfaces = new Set(elements
        .filter(element=>element.matches('canvas[data-mh-canvas][data-mh-owner]') && canvasElementVisible(element,root)).map(element=>element.dataset.mhOwner));
      for (const element of elements) {
        if(element.closest('[data-mh-preview-buffer="hidden"]'))continue;
        const owner = canvasElementOwner(element);
        if (!owner || !selection.includes(owner)) continue;
        if (!canvasElementVisible(element,root)) continue;
        const surface = element.matches('canvas[data-mh-canvas]');
        const transform = canvasTransformTarget(element,root);
        // A bound Layer keeps its handles. A surface only supplies a fallback
        // outline when it has no visible, same-owner transform boundary.
        if (surface && transform && canvasElementVisible(transform,root) && transform.getClientRects().length) continue;
        if (!surface && surfaces.has(owner) && transform !== element) continue;
        // A zero-scale box still has a layout rect; display:none does not.
        if (!element.getClientRects().length) continue;
        const rect = viewportBounds(element);
        const fallback = (restriction:SelectionOutline['restriction']) => next.push({element,readonly:true,restriction,disabled:{},points:[
          {x:rect.left,y:rect.top},{x:rect.right,y:rect.top},{x:rect.right,y:rect.bottom},{x:rect.left,y:rect.bottom},
        ].map(point=>({x:(point.x-bounds.x)/(cssScale||1),y:(point.y-bounds.y)/(cssScale||1)}))});
        try {
          if(element.matches('canvas[data-mh-canvas]')){fallback(['three','webgl2'].includes(element.dataset.mhCanvas!)?'webgl':'surface');continue;}
          const parent = parentLinear(element),
            own = new DOMMatrixReadOnly(
              getComputedStyle(element).transform === "none"
                ? undefined
                : getComputedStyle(element).transform,
            );
          if (!own.is2D) {fallback('spatial');continue;}
          const size=layoutSize(element);
          const points = [
            [-0.5, -0.5],
            [0.5, -0.5],
            [0.5, 0.5],
            [-0.5, 0.5],
          ].map(([x, y]) => {
            const local = vector(
                own,
                x * size.width,
                y * size.height,
              ),
              screen = vector(parent, local.x, local.y);
            return {
              x:
                (rect.x + rect.width / 2 + screen.x - bounds.x) /
                (cssScale || 1),
              y:
                (rect.y + rect.height / 2 + screen.y - bounds.y) /
                (cssScale || 1),
            };
          });
          next.push({
            element,
            points,
            readonly: element.hasAttribute("data-mh-readonly"),
            restriction: element.hasAttribute('data-mh-readonly') ? 'computed' : undefined,
            disabled: Object.fromEntries((["scale", "rotate", "resize", "anchor"] as const).map(kind => [kind, gestureDisabledReason(parent, own, kind)])),
          });
        } catch (error) {
          // Show a screen-space selection boundary even when 2D transform
          // handles cannot describe the projected object.
          fallback(error instanceof Canvas3DTransformError ? 'spatial' : 'unsupported');
        }
      }
      setOutlines(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const element of viewportElements<HTMLElement>(root,
      "[data-mh-layer],[data-mh-owner],[data-mh-geometry]",
    )) {
      if(element.closest('[data-mh-preview-buffer="hidden"]'))continue;
      const id =
        element.dataset.mhLayer ??
        element.dataset.mhOwner ??
        element.dataset.mhGeometry;
      if (id && selection.includes(id)) observer.observe(element);
    }
    const swaps=new MutationObserver(measure);swaps.observe(root,{subtree:true,attributes:true,attributeFilter:['data-mh-preview-buffer'],childList:true});
    for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe[data-mh-composition-viewport]')) if (frame.contentDocument) swaps.observe(frame.contentDocument,{subtree:true,attributes:true,attributeFilter:['data-mh-preview-buffer'],childList:true});
    return () => {observer.disconnect();swaps.disconnect();};
  }, [stage, selection, version, enabled]);
  const messages = {
    spatial:text('这是 3D 图层，虚线框表示选中范围。暂不支持 3D 拖动，请在右侧属性面板调整。'),
    webgl:text('这是 3D / WebGL 绘图画布，虚线框表示整体选中。暂不支持直接拖动，请在右侧属性面板调整。'),
    surface:text('这是绘图画布，虚线框表示整体选中。暂不支持直接拖动，请在右侧属性面板调整。'),
    computed:text('虚线框表示已选中，但此对象的变换由代码计算或未开放拖动。可在属性面板调整已开放的参数。'),
    unsupported:text('虚线框表示选中范围。此对象的变换暂不支持直接拖动，请在右侧属性面板调整。'),
  };
  const restrictions=[...new Set(outlines.flatMap(outline=>outline.restriction?[outline.restriction]:[]))];
  return (
    <div data-studio-canvas-overlay="" className="studio-selection-overlay" aria-label={text("画布选框")}>
      {restrictions.length>0&&<MonitorNotice tone="warning">{restrictions.map(reason=><p key={reason}>{messages[reason]}</p>)}</MonitorNotice>}
      {outlines.map(({ element, points, readonly, disabled }, index) => {
        const size = layoutSize(element);
        const anchorX = (Number(element.dataset.mhAnchorX) || 0) / (size.width || 1);
        const anchorY = (Number(element.dataset.mhAnchorY) || 0) / (size.height || 1);
        const center = {
            x: points.reduce((sum, p) => sum + p.x, 0) / 4,
            y: points.reduce((sum, p) => sum + p.y, 0) / 4,
          },
          top = {
            x: (points[0].x + points[1].x) / 2,
            y: (points[0].y + points[1].y) / 2,
          },
          length = Math.hypot(top.x - center.x, top.y - center.y) || 1,
          rotate = {
            x: top.x + ((top.x - center.x) / length) * 24,
            y: top.y + (top.x === center.x && top.y === center.y ? -24 : ((top.y - center.y) / length) * 24),
          };
        return (
          <div key={index}>
            <svg className="studio-selection-outline">
              <polygon
                points={points.map((p) => `${p.x},${p.y}`).join(" ")}
                fill="none"
                stroke="var(--studio-primary,#b45b4e)"
                strokeWidth="1"
                strokeDasharray={readonly ? "3 3" : undefined}
              />
            </svg>
            {!readonly && (
              <>
                {element.hasAttribute('data-mh-basic')&&<button data-telemetry-id="studio.selection-overlay.button.003" className="studio-selection-handle studio-selection-anchor" aria-label={text("调整{0}锚点",[label(element)])} disabled={!!disabled.anchor} title={disabled.anchor ?? text("拖动锚点，同时补偿位置")} style={{left:points[0].x+(points[1].x-points[0].x)*anchorX+(points[3].x-points[0].x)*anchorY,top:points[0].y+(points[1].y-points[0].y)*anchorX+(points[3].y-points[0].y)*anchorY}} onPointerDown={event=>onHandle(event,element,'anchor')}>＋</button>}
                {points.map((point, i) => (
                  <button data-telemetry-id="studio.selection-overlay.button.001"
                    disabled={!!disabled[(element.hasAttribute("data-mh-geometry") || element.getAttribute("data-mh-basic")?.includes('"width"')) ? "resize" : "scale"]}
                    title={disabled[(element.hasAttribute("data-mh-geometry") || element.getAttribute("data-mh-basic")?.includes('"width"')) ? "resize" : "scale"]}
                    key={i}
                    className="studio-selection-handle"
                    aria-label={text("调整{0}角点 {1}",[label(element),i+1])}
                    style={{ left: point.x, top: point.y }}
                    onPointerDown={(event) =>
                      onHandle(
                        event,
                        element,
                        (element.hasAttribute("data-mh-geometry")||element.getAttribute("data-mh-basic")?.includes('"width"'))
                          ? "resize"
                          : "scale",
                        { x: i === 1 || i === 2 ? 1 : 0, y: i >= 2 ? 1 : 0 },
                      )
                    }
                  />
                ))}
                <button data-telemetry-id="studio.selection-overlay.button.002"
                  className="studio-selection-handle rotate"
                  disabled={!!disabled.rotate} title={disabled.rotate}
                  aria-label={text("旋转{0}",[label(element)])}
                  style={{ left: rotate.x, top: rotate.y }}
                  onPointerDown={(event) => onHandle(event, element, "rotate")}
                >
                  <RotateCw size={12} strokeWidth={2.5} aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
