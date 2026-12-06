import { Fragment, useId, type MouseEvent, type ReactNode } from "react";
import { Copy, Trash2, ArrowUp, ArrowDown, Layers, MoreHorizontal, ChevronRight, Pencil } from "lucide-react";
import { Button } from "@motionharness/ui/button";
import { CornerFrame } from "@motionharness/ui/decoration";
import { Checkbox } from "@motionharness/ui/checkbox";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@motionharness/ui/dropdown-menu";
import { useStudioI18n } from "../../lib/i18n.js";
import type { InstanceNode } from "../../studio/instance-tree.js";
import type { GalleryGroup, layerGalleryModel } from "../../studio/layer-gallery.js";
import {PendingDeletionHint} from './PendingDeletionHint.js';

/** Full-width sections express group membership without indenting the thumbnail grid. */
export function LayerGallery({ tree, model, collapsed, onToggleGroup, included, selected, select, hiddenTimelineInstances, onTimelineDisplay, thumbnail, locked, operate, rename, pendingInstances,cameraId }: {
  pendingInstances?:ReadonlySet<string>;cameraId?:string;
  tree: InstanceNode;
  model: ReturnType<typeof layerGalleryModel>;
  collapsed: ReadonlySet<string>;
  onToggleGroup(id: string): void;
  included?: ReadonlySet<string>;
  selected: readonly string[];
  select(ids: string[]): void;
  hiddenTimelineInstances: readonly string[];
  onTimelineDisplay?(id: string, visible: boolean): void;
  thumbnail?(id: string): ReactNode;
  locked: boolean;
  rename(node: InstanceNode): void;
  operate(node: InstanceNode, operation: "duplicate" | "remove" | "move" | "cancel-delete", index?: number): Promise<void>;
}) {
  const { text } = useStudioI18n(), disclosureId = useId();
  const groups = new Map(model.groups.map(group => [group.node.id, group]));
  const selectNode = (id: string, event: MouseEvent) => select(event.shiftKey || event.metaKey || event.ctrlKey
    ? selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id] : [id]);
  const timelineCheckbox = (node: InstanceNode) => onTimelineDisplay && <Checkbox data-telemetry-id="layers.gallery.timeline"
    title={text("在时间线显示{0}", [node.label])} aria-label={text("在时间线显示{0}", [node.label])}
    checked={!hiddenTimelineInstances.includes(node.id)} onCheckedChange={value => onTimelineDisplay(node.id, value === true)}/>;
  const actions = (node: InstanceNode) => node.id !== tree.id && <DropdownMenu>
    <DropdownMenuTrigger asChild><Button data-telemetry-id="layers.gallery.more" className="studio-layer-more" variant="ghost" size="icon-xs" aria-label={text("{0}的更多操作", [node.label])} title={text("更多操作")}><MoreHorizontal/></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem data-telemetry-id="layers.gallery.rename" disabled={locked} onSelect={() => rename(node)}><Pencil/>{text('重命名图层')}</DropdownMenuItem>
      {node.list && <><DropdownMenuSeparator/>
      <DropdownMenuItem data-telemetry-id="layers.gallery.duplicate" disabled={locked || node.list.length >= node.list.max} onSelect={() => void operate(node, "duplicate")}><Copy/>{text("复制{0}", [node.label])}</DropdownMenuItem>
      <DropdownMenuItem data-telemetry-id="layers.gallery.move-up" disabled={locked || node.list.index === 0} title={text('排列前移（影响布局位置）')} onSelect={() => void operate(node, "move", node.list!.index - 1)}><ArrowUp/>{text('排列前移')}</DropdownMenuItem>
      <DropdownMenuItem data-telemetry-id="layers.gallery.move-down" disabled={locked || node.list.index === node.list.length - 1} title={text('排列后移（影响布局位置）')} onSelect={() => void operate(node, "move", node.list!.index + 1)}><ArrowDown/>{text('排列后移')}</DropdownMenuItem>
      </>}
      <DropdownMenuItem data-telemetry-id="layers.gallery.remove" variant="destructive" disabled={locked || node.id===cameraId} onSelect={() => void operate(node, pendingInstances?.has(node.id)?'cancel-delete':"remove")}><Trash2/>{text(pendingInstances?.has(node.id)?'取消删除{0}':"删除{0}", [node.label])}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
  const card = (node: InstanceNode) => <PendingDeletionHint key={node.id} pending={Boolean(pendingInstances?.has(node.id))}><CornerFrame asChild tone="neutral" surface><li className="studio-layer-card" data-pending-deletion={pendingInstances?.has(node.id)||undefined} data-selected={selected.includes(node.id) || undefined}>
    <div className="studio-layer-card-tools">{timelineCheckbox(node)}{actions(node)}</div>
    <Button data-telemetry-id="layers.gallery.select" className="studio-layer-card-select" variant="ghost" aria-label={node.label}
      aria-pressed={selected.includes(node.id)} title={node.label} onClick={event => selectNode(node.id, event)} onDoubleClick={() => rename(node)}>
      {thumbnail?.(node.id) ?? <span className="studio-layer-thumbnail" aria-hidden="true"><Layers/></span>}
      <span className="studio-layer-label">{node.label}</span>
    </Button>
  </li></CornerFrame></PendingDeletionHint>;
  function children(node: InstanceNode): ReactNode[] {
    const content: ReactNode[] = [], run: InstanceNode[] = [];
    const flush = () => { if (run.length) { content.push(<ul key={run[0].id} className="studio-layer-gallery">{run.map(card)}</ul>); run.length = 0; } };
    for (const child of node.children) {
      if (included && !included.has(child.id)) continue;
      if (child.children.length) { flush(); content.push(section(groups.get(child.id)!)); }
      else run.push(child);
    }
    flush();
    return content;
  }
  function section(group: GalleryGroup): ReactNode {
    const {node, path, layerCount} = group, label = path.map(item => item.label).join(' / ');
    const closed = collapsed.has(node.id), contentId = `${disclosureId}-${node.id}`;
    return <section key={node.id} className="studio-layer-group" data-gallery-group={node.id} data-selected={selected.includes(node.id) || undefined}
      aria-label={text("分组：{0}", [label])}>
      <PendingDeletionHint pending={Boolean(pendingInstances?.has(node.id))}><header data-pending-deletion={pendingInstances?.has(node.id)||undefined}>
        <Button data-telemetry-id="layers.group.toggle" className="studio-layer-group-toggle" variant="ghost" size="icon-xs"
          aria-label={text(closed ? "展开分组{0}" : "收起分组{0}", [label])} aria-expanded={!closed} aria-controls={contentId}
          onClick={() => onToggleGroup(node.id)}><ChevronRight size={14}/></Button>
        {timelineCheckbox(node)}
        <span className="studio-layer-group-path">{path.map((item, index) => <Fragment key={item.id}>
          {index > 0 && <span aria-hidden="true"> / </span>}
          <Button data-telemetry-id="layers.group.select" variant="ghost" aria-label={text("选择分组{0}", [path.slice(0, index + 1).map(crumb => crumb.label).join(' / ')])}
            title={item.label} aria-pressed={selected.includes(item.id)} data-current={index === path.length - 1 || undefined}
            onClick={event => selectNode(item.id, event)} onDoubleClick={() => rename(item)}>{item.label}</Button>
        </Fragment>)}</span>
        <span className="studio-layer-group-count">{text("{0} 个图层", [layerCount])}</span>
        {actions(node)}
      </header></PendingDeletionHint>
      {!closed && <div id={contentId} className="studio-layer-group-body">{children(node)}</div>}
    </section>;
  }
  return <>
    <div className="studio-layer-gallery-sections" role="region" aria-label={text("图层预览")}>
      {model.active ? (!included || included.has(model.active.node.id) ? section(model.active) : null) : children(tree)}
    </div>
  </>;
}
