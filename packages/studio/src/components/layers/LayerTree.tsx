import {InstanceContextMenu,type InstanceMenuTarget} from './InstanceContextMenu.js';
import {AiMarkerTarget} from '../timeline/AiMarkerTarget.js';
import { useStudioI18n } from "../../lib/i18n.js";
import { Checkbox } from "@motionharness/ui/checkbox";
import { useState, useRef, useEffect, useMemo, type ReactNode } from "react";
import {
  ChevronRight,
  ChevronDown,
  Copy,
  Trash2,
  ArrowUp,
  ArrowDown,
  Layers,
  List,
  LayoutGrid,
  Pencil,
} from "lucide-react";
import {compositionInstanceOwners,type CompositionDocument} from "@motionharness/core/composition";
import {pendingLayerDeletions} from '../../studio/pending-deletion.js';
import {deleteSelectedInstances} from '../../studio/delete-selection.js';
import {PendingDeletionHint} from './PendingDeletionHint.js';
import type { CompositionSchema } from "@motionharness/sdk";
import type { CompositionOperation } from "@motionharness/core/composition-commands";
import type { InstanceNode } from "../../studio/instance-tree.js";
import { Button } from "@motionharness/ui/button";
import { LayerGallery } from "./LayerGallery.js";
import { layerGalleryModel } from "../../studio/layer-gallery.js";
import { useLayerSearch } from "../../studio/layer-search.js";
import { LayerSearchTools } from "./LayerSearchTools.js";
import { LayerNameDialog } from './LayerNameDialog.js';
export function LayerTree({
  document,
  schema,
  selected,
  select,
  locked,
  commit,
  hiddenTimelineInstances = [],
  onTimelineDisplay,
  thumbnail, time=0,
}: {
  time?:number;
  thumbnail?(id: string): ReactNode;
  hiddenTimelineInstances?: readonly string[];
  onTimelineDisplay?(id: string, visible: boolean): void;
  document: CompositionDocument;
  schema: CompositionSchema;
  selected: readonly string[];
  select(ids: string[]): void;
  locked: boolean;
  commit(operations: CompositionOperation[]): Promise<void>;
}) {
  const {text}=useStudioI18n();
  const deletions=useMemo(()=>pendingLayerDeletions(document,compositionInstanceOwners(document,schema)),[document,schema]);
  const [contextMenu,setContextMenu]=useState<InstanceMenuTarget>();
  const [savedCollapsed, setSavedCollapsed] = useState<Set<string>>(new Set()),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const [viewMode, setViewMode] = useState<"list" | "preview">("list");
  const [savedGalleryCollapsed, setSavedGalleryCollapsed] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<{ node: InstanceNode; revision: number } | null>(null);
  const rename = (node: InstanceNode) => { if (!locked && !pending && node.id !== document.rootInstanceId) setRenaming({ node, revision: document.revision }); };
  const dragged = useRef<{ node: InstanceNode; revision: number } | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const search = useLayerSearch(document, schema, selected, time);
  const { tree, result } = search;
  const [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(new Set());
  const [searchGalleryCollapsed, setSearchGalleryCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => { setSearchCollapsed(new Set()); setSearchGalleryCollapsed(new Set()); }, [search.signature]);
  const [collapsed, setCollapsed] = result.active ? [searchCollapsed, setSearchCollapsed] as const : [savedCollapsed, setSavedCollapsed] as const;
  const [galleryCollapsed, setGalleryCollapsed] = result.active ? [searchGalleryCollapsed, setSearchGalleryCollapsed] as const : [savedGalleryCollapsed, setSavedGalleryCollapsed] as const;
  const gallery = layerGalleryModel(tree, search.filter.groupId, result.active ? result.included : undefined);
  const children = (node: InstanceNode) => node.children.filter(child => result.included.has(child.id));
  const visible: InstanceNode[] = [];
  const groupOwners = new Map<string, string>();
  const flatten = (node: InstanceNode) => {
    visible.push(node);
    if (!collapsed.has(node.id))
      for (const child of children(node)) {
        groupOwners.set(child.id, node.id);
        flatten(child);
      }
  };
  children(tree).forEach(flatten);
  const focus = (id?: string) => {
    if (id) {
      buttons.current.get(id)?.focus();
      select([id]);
    }
  };
  const operate = async (
    node: InstanceNode,
    operation: "duplicate" | "remove" | "move" | "cancel-delete",
    index?: number,
  ) => {
    if (locked || pending) return;
    if(operation!=='remove'&&operation!=='cancel-delete'&&!node.list)return;
    setPending(true);
    setError("");
    try {
      if(operation==='remove'){
        const operations=deleteSelectedInstances(document,schema,[node.id]);
        if(operations.length)await commit(operations);
        return;
      }
      if(operation==='cancel-delete'){
        const marker=deletions.get(node.id);if(marker)await commit([{type:'markers',operation:'remove',ids:[marker.id]}]);
        return;
      }
      await commit([
        {
          type: "list",
          ownerId: node.list!.ownerId,
          parameter: node.list!.parameter,
          instanceId: node.id,
          operation,
          index,
        },
      ]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  const row = (node: InstanceNode, depth = 0) => (
    <li
      key={node.id}
      role="treeitem"
      data-has-children={node.children.length>0||undefined}
      aria-selected={selected.includes(node.id)}
      aria-expanded={node.children.length ? !collapsed.has(node.id) : undefined}
    >
      <AiMarkerTarget target={{kind:'instance',instanceId:node.id}} showMarkers={false}><PendingDeletionHint pending={deletions.has(node.id)}><div
        onContextMenu={event=>{event.preventDefault();event.stopPropagation();const ids=selected.includes(node.id)?selected:[node.id];if(!selected.includes(node.id))select([node.id]);setContextMenu({x:event.clientX,y:event.clientY,id:node.id,ids});}}
        className="studio-layer-row"
        data-pending-deletion={deletions.has(node.id)||undefined}
        data-selected={selected.includes(node.id)||undefined}
        data-search-context={result.active && !result.matches.has(node.id) || undefined}
        style={{ paddingLeft: depth * 12 + 4 }}
        draggable={Boolean(node.list || document.instances[node.id].componentId==='mh.text') && !locked && !pending}
        onDragStart={(event) => {
          if ((!node.list && document.instances[node.id].componentId!=='mh.text') || locked || pending) {
            event.preventDefault();
            return;
          }
          dragged.current = { node, revision: document.revision };
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", node.id);
        }}
        onDragEnd={() => {
          dragged.current = null;
        }}
        onDragOver={(event) => {
          const active = dragged.current;
          if(active&&document.instances[active.node.id].componentId==='mh.text'){
            const allowed=document.instances[node.id].componentId==='mh.text'&&!locked&&!pending;
            if(allowed){event.preventDefault();event.dataTransfer.dropEffect='move';setError('');}
            else {event.dataTransfer.dropEffect='none';setError('文本暂时只能放在画布顶层；拖到其他自由文本处可调整顺序。');}
            return;
          }
          const from = active?.node.list;
          if (
            from &&
            node.list &&
            from.ownerId === node.list.ownerId &&
            from.parameter === node.list.parameter &&
            !locked &&
            !pending
          ) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          }
        }}
        onDrop={(event) => {
          const active = dragged.current;
          dragged.current = null;
          if(active&&document.instances[active.node.id].componentId==='mh.text'){
            event.preventDefault();event.stopPropagation();
            if(locked||pending)return;
            if(active.revision!==document.revision){setError('图层已变化，请重新拖动。');return;}
            if(document.instances[node.id].componentId!=='mh.text'){setError('文本暂时只能放在画布顶层；拖到其他自由文本处可调整顺序。');return;}
            if(active.node.id!==node.id){setPending(true);setError('');void commit([{type:'layer-order',instanceId:active.node.id,targetId:node.id}]).catch(cause=>setError(String(cause))).finally(()=>setPending(false));}
            return;
          }
          if (!active || !node.list) return;
          event.preventDefault();
          event.stopPropagation();
          if (active.revision !== document.revision) {
            setError("图层已变化，请重新拖动。");
            return;
          }
          if (
            active.node.list?.ownerId !== node.list.ownerId ||
            active.node.list.parameter !== node.list.parameter
          ) {
            setError("只能在同一列表中调整顺序。");
            return;
          }
          if (active.node.id !== node.id)
            void operate(active.node, "move", node.list.index);
        }}
      >
        {node.children.length ? (
          <Button data-telemetry-id="components.layers.layer-tree.button.001"
            className="studio-layer-disclosure"
            variant="ghost"
            size="icon-xs"
            aria-label={text(collapsed.has(node.id)?"展开{0}":"折叠{0}",[node.label])}
            onClick={() =>
              setCollapsed((current) => {
                const next = new Set(current);
                if (next.has(node.id)) next.delete(node.id);
                else next.add(node.id);
                return next;
              })
            }
          >
            {collapsed.has(node.id) ? <ChevronRight /> : <ChevronDown />}
          </Button>
        ) : (
          <span className="studio-layer-leaf" aria-hidden="true"><Layers size={14} /></span>
        )}
        {onTimelineDisplay && (
          <Checkbox data-telemetry-id="components.layers.layer-tree.checkbox.001"
            title={text("在时间线显示{0}",[node.label])}
            aria-label={text("在时间线显示{0}",[node.label])}
            checked={!hiddenTimelineInstances.includes(node.id)}
            onCheckedChange={(value) =>
              onTimelineDisplay(node.id, value === true)
            }
          />
        )}
        <Button data-telemetry-id="components.layers.layer-tree.button.002"
          variant="ghost"
          size="sm"
          className="studio-layer-name"
          ref={(element) => {
            if (element) buttons.current.set(node.id, element);
            else buttons.current.delete(node.id);
          }}
          onKeyDown={(event) => {
            const index = visible.findIndex((item) => item.id === node.id);
            if (
              ![
                "ArrowUp",
                "ArrowDown",
                "ArrowLeft",
                "ArrowRight",
                "Home",
                "End",
              ].includes(event.key)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "ArrowUp")
              focus(visible[Math.max(0, index - 1)]?.id);
            if (event.key === "ArrowDown")
              focus(visible[Math.min(visible.length - 1, index + 1)]?.id);
            if (event.key === "Home") focus(visible[0]?.id);
            if (event.key === "End") focus(visible.at(-1)?.id);
            if (event.key === "ArrowLeft") {
              if (node.children.length && !collapsed.has(node.id))
                setCollapsed((current) => new Set([...current, node.id]));
              else focus(groupOwners.get(node.id));
            }
            if (event.key === "ArrowRight") {
              if (collapsed.has(node.id))
                setCollapsed((current) => {
                  const next = new Set(current);
                  next.delete(node.id);
                  return next;
                });
              else focus(children(node)[0]?.id);
            }
          }}
          aria-pressed={selected.includes(node.id)}
          onDoubleClick={() => rename(node)}
          aria-label={node.label}
          title={`${node.label} · ${document.instances[node.id].componentId}`}
          onClick={(event) =>
            select(
              event.shiftKey || event.metaKey || event.ctrlKey
                ? selected.includes(node.id)
                  ? selected.filter((id) => id !== node.id)
                  : [...selected, node.id]
                : [node.id],
            )
          }
        >
          <span className="studio-layer-label">{node.label}</span>
        </Button>
        {node.id !== document.rootInstanceId && <Button data-telemetry-id="layers.list.rename" variant="ghost" size="icon-xs"
          aria-label={text('重命名{0}', [node.label])} title={text('重命名图层')} disabled={locked || pending} onClick={() => rename(node)}><Pencil/></Button>}
        {node.list && (
          <span className="studio-layer-actions">
            <Button data-telemetry-id="components.layers.layer-tree.button.003"
              variant="ghost"
              size="icon-xs"
              aria-label={text("复制{0}",[node.label])}
              disabled={locked || pending || node.list.length >= node.list.max}
              onClick={() => void operate(node, "duplicate")}
            >
              <Copy />
            </Button>
            <Button data-telemetry-id="components.layers.layer-tree.button.004"
              variant="ghost"
              size="icon-xs"
              aria-label={text("将{0}在排列中前移",[node.label])}
              title={text('排列前移（影响布局位置）')}
              disabled={locked || pending || node.list.index === 0}
              onClick={() => void operate(node, "move", node.list!.index - 1)}
            >
              <ArrowUp />
            </Button>
            <Button data-telemetry-id="components.layers.layer-tree.button.005"
              variant="ghost"
              size="icon-xs"
              aria-label={text("将{0}在排列中后移",[node.label])}
              title={text('排列后移（影响布局位置）')}
              disabled={
                locked || pending || node.list.index === node.list.length - 1
              }
              onClick={() => void operate(node, "move", node.list!.index + 1)}
            >
              <ArrowDown />
            </Button>
          </span>
        )}
        {node.id!==document.rootInstanceId&&node.id!==document.cameraInstanceId&&<Button data-telemetry-id="components.layers.layer-tree.button.006"
              variant="ghost"
              size="icon-xs"
              aria-label={text(deletions.has(node.id)?'取消删除{0}':"删除{0}",[node.label])}
              disabled={locked || pending}
              onClick={() => void operate(node, deletions.has(node.id)?'cancel-delete':"remove")}
            >
              <Trash2 />
            </Button>}
      </div></PendingDeletionHint></AiMarkerTarget>
      {node.children.length > 0 && !collapsed.has(node.id) && (
        <ul role="group">
          {children(node).map((child) => row(child, depth + 1))}
        </ul>
      )}
    </li>
  );
  return (
    <section className="studio-layer-tree" data-view={viewMode}>
      <header className="studio-layer-toolbar">
        <div className="studio-layer-heading">
          <h2>{text(viewMode === 'preview' ? "图层预览" : "图层列表")}</h2>
          <span className="studio-layer-count">{result.active ? text("匹配 {0} 个图层", [result.count]) : text("{0} 个图层 · {1} 个组", [gallery.layerCount, gallery.groupCount])}</span>
        </div>
        <LayerSearchTools search={search}/>
        <div className="studio-layer-view-switch" role="group" aria-label={text("图层显示方式")}>
        <Button data-telemetry-id="components.layers.layer-tree.button.007"
          size="icon-xs"
          variant="ghost"
          aria-label={text("列表显示图层")}
          title={text("列表显示图层")}
          aria-pressed={viewMode === "list"}
          onClick={() => setViewMode("list")}
        >
          <List />
        </Button>
        <Button data-telemetry-id="components.layers.layer-tree.button.008"
          size="icon-xs"
          variant="ghost"
          aria-label={text("预览图显示图层")}
          title={text("预览图显示图层")}
          aria-pressed={viewMode === "preview"}
          onClick={() => setViewMode("preview")}
        >
          <LayoutGrid />
        </Button>
        </div>
      </header>
      {/* Only the list scrolls, so the toolbar stays in view without painting over rows. */}
      <div className="studio-layer-scroll">
      <p className="studio-layer-help">
        {text("勾选图层加入时间线，点击名称定位与调整。取消勾选组仍保留子图层。")}
      </p>
      {error && (
        <p role="alert" className="studio-field-error">
          {text(error)}
        </p>
      )}
      {result.active && !result.count && <p className="studio-field-description" role="status">{text("没有匹配的图层，试试其他关键词或清除筛选。")}</p>}
      {viewMode === "preview" ? <LayerGallery tree={tree} model={gallery} collapsed={galleryCollapsed} included={result.included} pendingInstances={new Set(deletions.keys())} cameraId={document.cameraInstanceId}
        onToggleGroup={id=>setGalleryCollapsed(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;})}
        selected={selected} select={select} hiddenTimelineInstances={hiddenTimelineInstances} onTimelineDisplay={onTimelineDisplay} thumbnail={thumbnail} locked={locked || pending} operate={operate} rename={rename} /> : <ul role="tree" aria-label={text("对象层级")} aria-multiselectable="true">
        {children(tree).map(node=>row(node))}
      </ul>}
      <InstanceContextMenu target={contextMenu} close={()=>setContextMenu(undefined)} document={document} schema={schema} time={time} locked={locked||pending} select={select} commit={async(operations,revision)=>{if(revision!==document.revision)throw new Error('图层已变化，请重新打开菜单。');await commit(operations);}}/>
      <p className="studio-layer-footer">{text("Shift / ⌘ / Ctrl 点选可多选")}</p>
      </div>
      {renaming && <LayerNameDialog key={renaming.node.id} name={renaming.node.label} locked={locked || pending} close={() => setRenaming(null)}
        rename={async name => {
          if (renaming.revision !== document.revision) throw new Error('图层已变化，请关闭后重新命名。');
          await commit([{ type: 'instance/rename', instanceId: renaming.node.id, name }]);
        }}/>}
    </section>
  );
}
