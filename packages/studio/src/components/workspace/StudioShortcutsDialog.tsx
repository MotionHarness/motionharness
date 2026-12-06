import { useCallback, useId, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@motionharness/ui/dialog";
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";
import { Kbd } from "@motionharness/ui/kbd";
import { useStudioI18n } from "../../lib/i18n.js";
import { useStudioFeatures } from "../../studio/studio-features.js";
import { changeStudioShortcut, expandShortcutKey, performanceShortcut, resetStudioShortcuts, shortcutIssue, shortcutKeyLabel, shortcutKeys, studioShortcutActions, studioShortcutKey, useStudioShortcutBindings, type StudioShortcutId } from "../../studio/shortcut-bindings.js";

type Shortcut = ({ action: string; keys: readonly string[]; diagnostics?: boolean } | { id: StudioShortcutId }) & { context?: string };
type Group = { title: string; pro?: boolean; agent?: boolean; entries: readonly Shortcut[] };

// Local editing and navigation keys are documented alongside the configurable commands.
const groups: readonly Group[] = [
  { title: "工作区", entries: [
    { id: "playback", context: "用鼠标操作按钮、筛选或滑块后可播停。输入框、打开的菜单和对话框，以及用 Tab 聚焦的控件优先。" },
    { id: "fullscreen" },
    { action: "退出全屏预览", keys: ["Esc"], context: "弹层或当前编辑操作优先响应。" },
    { id: "undo" },
    { id: "redo" },
    { action: "显示或隐藏性能诊断入口", keys: [performanceShortcut], diagnostics: true },
    { action: "切换到下一个或上一个控件", keys: ["Tab", "Shift+Tab"] },
    { action: "激活当前按钮", keys: ["Enter", "Space"], context: "用 Tab 聚焦按钮后也可按空格。" },
    { action: "关闭菜单或对话框", keys: ["Esc"] },
  ] },
  { title: "时间线与播放位置", entries: [
    { id: "stepBack", context: "焦点在时间线或播放位置。" },
    { id: "stepForward", context: "焦点在时间线或播放位置。" },
    { id: "jumpStart", context: "焦点在时间标尺或播放位置。" },
    { id: "jumpEnd", context: "焦点在时间标尺或播放位置。" },
    { id: "zoomIn", context: "时间线展开时，焦点在时间线内。" },
    { id: "zoomOut", context: "时间线展开时，焦点在时间线内。" },
    { id: "zoomFit", context: "时间线展开时，焦点在时间线内。" },
  ] },
  { title: "AI 标记与 To Agent", agent: true, entries: [
    { id: "pointMarker" },
    { action: "提交 To Agent 备注", keys: ["Enter"] },
    { action: "在 To Agent 备注中换行", keys: ["Shift+Enter"] },
    { action: "粘贴剪贴板中的附件", keys: ["Cmd/Ctrl+V"], context: "焦点在 To Agent 输入框。" },
    { action: "退出标记输入或点选", keys: ["Esc"] },
    { action: "打开当前时间线标记", keys: ["Enter"] },
    { action: "删除当前标记", keys: ["Delete", "Backspace"], context: "焦点在固定打开的标记信息面板。" },
    { action: "移动标记范围终点一帧", keys: ["← / →"], context: "焦点在标记范围的末端手柄。" },
    { action: "移动标记范围终点一秒", keys: ["Shift+←/→"], context: "焦点在标记范围的末端手柄。" },
  ] },
  { title: "图层与关键帧", pro: true, entries: [
    { id: "copyKeys", context: "焦点在时间线或关键帧控件。" },
    { id: "cutKeys", context: "焦点在时间线或关键帧控件。" },
    { id: "pasteKeys", context: "焦点在时间线或关键帧控件。" },
    { id: "removeSelection" },
    { action: "定位并查看当前关键帧", keys: ["Enter", "Space"] },
    { action: "将当前关键帧加入多选", keys: ["Shift+Enter", "Shift+Space", "Cmd/Ctrl+Enter", "Cmd/Ctrl+Space"] },
    { action: "调整同组图层的前后顺序", keys: ["↑ / ↓"], context: "焦点在时间线的图层排序手柄。" },
    { action: "移动片段或调整边界一帧", keys: ["← / →"], context: "焦点在片段或其边界手柄。" },
    { action: "在图层列表中切换焦点", keys: ["↑ / ↓", "Home", "End"] },
    { action: "折叠、展开图层组或进入上下级", keys: ["← / →"], context: "焦点在图层列表。" },
    { action: "应用图层搜索并关闭搜索框", keys: ["Enter"], context: "焦点在图层搜索框。" },
  ] },
  { title: "运动曲线与变速", pro: true, entries: [
    { action: "移动曲线控制柄", keys: ["↑↓←→"], context: "在运动曲线里，按住 Alt 细调、Shift 大步调节；在贝塞尔编辑器里，按住 Shift 细调。" },
    { action: "关闭曲线预设", keys: ["Esc"] },
    { action: "在播放头添加速度点", keys: ["Insert"], context: "焦点在变速控件。" },
    { action: "移动速度点一帧", keys: ["← / →"], context: "焦点在速度点。" },
    { action: "打开速度点菜单", keys: ["Enter"], context: "焦点在速度点。" },
    { action: "删除速度点", keys: ["Delete", "Backspace"], context: "焦点在速度点。" },
    { action: "调整区间速度", keys: ["↑ / ↓", "Shift+↑/↓"], context: "焦点在区间速度线上。普通步长为 1 个百分点，按住 Shift 为 0.1 个百分点。" },
  ] },
  { title: "输入、参数与面板", entries: [
    { action: "确认单行输入", keys: ["Enter"], context: "例如工程名称、时间、参数值和表格单元格。" },
    { action: "确认多行文本参数", keys: ["Cmd/Ctrl+Enter"], context: "Pro 文本参数。" },
    { action: "取消当前输入或拖动", keys: ["Esc"], context: "适用于数值、文本、颜色和可取消的拖动。" },
    { action: "调节数值或细调", keys: ["↑ / ↓", "Shift+↑/↓"], context: "焦点在数值输入框。" },
    { action: "调节旋钮", keys: ["↑↓←→", "PageUp", "PageDown", "Home", "End"], context: "方向键逐步调节，Shift 细调，PageUp / PageDown 大步调节，Home / End 跳到可用端点。" },
    { action: "调节滑杆", keys: ["↑↓←→", "Shift+↑↓←→", "PageUp", "PageDown", "Home", "End"], context: "方向键逐步调节，Shift 加方向键或 PageUp / PageDown 大步调节，Home / End 跳到端点。" },
    { action: "切换表格单元格", keys: ["Alt+↑↓←→"], context: "Pro 表格参数；先确认或取消当前单元格的编辑。" },
    { action: "调整侧栏宽度或时间线高度", keys: ["← / →", "↑ / ↓"], context: "焦点在对应的面板分隔线上。" },
  ] },
  { title: "导出预览", entries: [
    { action: "逐帧调整预览位置或导出范围", keys: ["← / →"], context: "焦点在导出标尺或范围手柄。" },
    { action: "一次移动十帧", keys: ["Shift+←/→"], context: "焦点在导出标尺或范围手柄。" },
    { action: "用逐帧旋钮移动一帧或十帧", keys: ["↑↓←→", "PageUp", "PageDown"], context: "焦点在导出逐帧旋钮。" },
    { action: "跳到起点或终点", keys: ["Home", "End"], context: "焦点在导出标尺、范围手柄或逐帧旋钮。" },
    { action: "退出放大的导出预览", keys: ["Esc"] },
  ] },
  { title: "配合鼠标使用", entries: [
    { action: "缩放监视器画面", keys: ["Cmd/Ctrl+Wheel"], context: "鼠标位于监视器内。" },
    { action: "缩放或横向滚动时间线", keys: ["Cmd/Ctrl+Wheel", "Alt+Wheel", "Shift+Wheel"], context: "Cmd、Ctrl、Alt 缩放时间线，Shift 横向滚动。" },
    { action: "缩放曲线的数值轴", keys: ["Alt+Wheel"], context: "Pro 运动曲线的数值轴显示时。" },
    { action: "多选或取消选择单项", keys: ["Shift+Click", "Cmd/Ctrl+Click"], context: "用于标记、Pro 图层或关键帧。" },
    { action: "拖动时临时跳过吸附", keys: ["Alt+Drag"], context: "Pro 关键帧和速度点。" },
    { action: "只改时间或锁定控制柄方向", keys: ["Shift+Drag"], context: "Pro 运动曲线中的关键帧或控制柄。" },
    { action: "拖动时精细调节", keys: ["Shift+Drag"], context: "数值、旋钮和 Pro 区间速度。" },
  ] },
];

const normalize = (value: string) => value.toLowerCase().replace(/⌘|command/g, "cmd").replace(/−/g, "-").replace(/\s+/g, "");

export function StudioShortcutsDialog({ open, onOpenChange, returnFocusTo, diagnostics }: {
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusTo: HTMLElement | null;
  diagnostics?: boolean;
}) {
  const { text } = useStudioI18n();
  const bindings = useStudioShortcutBindings(), features = useStudioFeatures();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<StudioShortcutId | null>(null);
  const [candidate, setCandidate] = useState("");
  const [saveIssue, setSaveIssue] = useState<ReturnType<typeof shortcutIssue>>();
  const candidateIssue = editing && candidate ? shortcutIssue(editing, candidate, bindings) : undefined;
  const issue = saveIssue ?? candidateIssue;
  const editButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const captureInput = useCallback((node: HTMLInputElement | null) => node?.focus(), []);
  const clearEdit = () => { setEditing(null); setCandidate(""); setSaveIssue(undefined); };
  const finishEdit = () => {
    (editButton.current?.isConnected ? editButton.current : searchInput.current)?.focus({ preventScroll: true });
    clearEdit();
  };
  const save = (id: StudioShortcutId, chord?: string) => {
    const error = changeStudioShortcut(id, chord);
    if (error) { setSaveIssue(error); return; }
    // A search for the old key may hide this row as soon as it changes.
    if (query) { searchInput.current?.focus({ preventScroll: true }); clearEdit(); }
    else finishEdit();
  };
  const terms = query.trim().replace(/\s*\+\s*/g, "+").split(/\s+/).map(normalize).filter(Boolean);
  const letterKey = terms.length === 1 && /^[a-z]$/.test(terms[0]) ? terms[0] : null;
  const keyLabels: Record<string, string> = { Space: text("空格"), Wheel: text("滚轮"), Click: text("点击"), Drag: text("拖动") };
  const keyLabel = (key: string) => shortcutKeyLabel(key, keyLabels);
  const visible = open ? groups.filter(group => !group.agent || features.agent).map(group => ({
    ...group,
    entries: group.entries.map(entry => "id" in entry ? { ...entry, action: studioShortcutActions[entry.id].label, keys: shortcutKeys(entry.id, bindings) } : { ...entry, id: undefined })
      .filter(entry => {
        if ("diagnostics" in entry && entry.diagnostics && !diagnostics) return false;
        if (entry.id && entry.id === editing) return true;
        if (!terms.length) return true;
        if (letterKey) return entry.keys.some(key => normalize(key.split('+').at(-1)!) === letterKey);
        const keys = entry.keys.flatMap(key => [key, ...expandShortcutKey(key).flatMap(chord=>[chord, keyLabel(chord)])]);
        const labels = [entry.action, text(entry.action), group.title, text(group.title), entry.context ?? "", text(entry.context ?? ""), group.pro ? "Pro" : "", ...keys].map(normalize);
        return terms.every(term => labels.some(label => label.includes(term)));
      }),
  })).filter(group => group.entries.length) : [];
  const title = text("键盘快捷键");
  const search = text("搜索动作或按键");

  return <Dialog open={open} onOpenChange={next => { if (!next) { setQuery(""); clearEdit(); } onOpenChange(next); }}>
    <DialogContent className="studio-shortcuts-dialog" returnFocusTo={returnFocusTo} onEscapeKeyDown={event => {
      if (editing) { event.preventDefault(); if (!event.repeat && !event.isComposing) finishEdit(); }
    }}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{text("点击动作旁的「修改」来设置快捷键。标注 Pro 的操作仅在 Pro 工程中可用。")}</DialogDescription>
      </DialogHeader>
      <div className="studio-shortcut-tools">
        <Input ref={searchInput} data-telemetry-id="shortcuts.search" type="search" aria-label={search} placeholder={search} value={query} onChange={event => setQuery(event.target.value)} />
        <Button data-telemetry-id="shortcuts.reset-all" type="button" variant="outline" size="sm" disabled={!Object.keys(bindings).length} onClick={() => { resetStudioShortcuts(); searchInput.current?.focus({ preventScroll: true }); clearEdit(); }}>{text("恢复全部默认")}</Button>
      </div>
      <div className="studio-shortcuts-scroll" role="region" aria-label={title} tabIndex={0}>
        {visible.map(group => <section className="studio-shortcuts-group" key={group.title}>
          <h3>{text(group.title)}{group.pro && <small>Pro</small>}</h3>
          <dl>{group.entries.map(({ id, action, keys, context }) => <div className="studio-shortcut-row" data-editing={id && editing === id || undefined} key={action}>
            <dt>{text(action)}{context && <small>{text(context)}</small>}</dt>
            <dd>{keys.map(key => <Kbd key={key} size="sm">{keyLabel(key)}</Kbd>)}
              {id && <Button data-telemetry-id="shortcuts.edit" type="button" variant="ghost" size="sm" ref={editing === id ? editButton : undefined} aria-label={text("修改快捷键：{0}", [text(action)])}
                onClick={() => { setEditing(id); setCandidate(""); setSaveIssue(undefined); }}>{text("修改")}</Button>}
            </dd>
            {id && editing === id && <dd className="studio-shortcut-edit">
              <Input ref={captureInput} data-telemetry-id="shortcuts.capture" readOnly inputMode="none" aria-label={text("新快捷键：{0}", [text(action)])} aria-describedby={hintId} aria-invalid={Boolean(issue) || undefined}
                placeholder={text("按下新快捷键")} value={candidateIssue === 'reserved' ? '' : keyLabel(candidate)} onKeyDown={event => {
                  if (event.key === 'Tab' || event.key === 'Escape') return;
                  event.preventDefault(); event.stopPropagation();
                  if (event.repeat) return;
                  const chord = studioShortcutKey(event.nativeEvent);
                  if (!chord) return;
                  setCandidate(chord);
                  setSaveIssue(undefined);
                }}/>
              <p id={hintId} role="status" data-issue={Boolean(issue) || undefined}>{issue === 'reserved' ? text("这个按键不可用，请换一个组合。") : issue ? text("已用于「{0}」，请换一个组合。", [text(studioShortcutActions[issue].label)]) : text("按下新快捷键，可搭配修饰键。Esc 取消。")}</p>
              <div className="studio-shortcut-edit-actions">
                <Button data-telemetry-id="shortcuts.reset" type="button" variant="ghost" size="sm" disabled={bindings[id] === undefined} onClick={() => save(id)}>{text("恢复默认")}</Button>
                <Button data-telemetry-id="shortcuts.cancel" type="button" variant="outline" size="sm" onClick={finishEdit}>{text("取消")}</Button>
                <Button data-telemetry-id="shortcuts.save" type="button" size="sm" disabled={!candidate || !!candidateIssue} onClick={() => save(id, candidate)}>{text("保存")}</Button>
              </div>
            </dd>}
          </div>)}</dl>
        </section>)}
        {!visible.length && <p role="status" className="studio-shortcuts-empty">{text("没有找到匹配的快捷键。")}</p>}
      </div>
    </DialogContent>
  </Dialog>;
}
