import { randomUuid } from '@motionharness/core/browser-crypto';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Info, Send, RefreshCw, ChevronDown } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@motionharness/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@motionharness/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@motionharness/ui/dropdown-menu';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@motionharness/ui/dialog';
import { t, getLocale, subscribeLocale, localizeMessage, type MessageKey } from '@motionharness/core/i18n';
const tr = (key: string, values: readonly (string | number)[] = []) => values.length ? t(key as MessageKey, values) : localizeMessage(key);
import { StudioRequestError, type StudioExportActionContext, type StudioRequest } from '@motionharness/studio';

interface SendDestination {
  scope?: { databaseId: string; projectId: string };
  timelineId?: string;
  track?: number;
  recordFrame?: number;
  expectedTimelineFingerprint?: string;
}
interface BridgeTask {
  taskId: string;
  phase: string;
  progress?: { completed: number; total: number };
  error?: string | { message: string; hint?: string };
  message?: string;
  operation?: string;
  results?: { bindingId?: string }[];
  request?: SendDestination & { bindingId?: string; sourceId?: string; targets?: { bindingId?: string }[] };
  journal?: { send?: SendDestination; legacy?: { replacements?: { oldBindingId?: string }[] } };
}
interface BridgeBinding { id: string; name?: string; revision?: number }
interface BridgeInspection {
  state: string;
  current?: { contentVersion: string };
  binding?: { id: string; appliedContentVersion?: string };
  actual?: { associationVerified: boolean };
  error?: { message?: string };
}
interface PreparedBridgeAction {
  command: 'send' | 'update';
  title: string;
  message: string;
  target: { projectName: string; timelineName?: string; mediaName?: string; track?: number; recordFrame?: number; timecode?: string };
  usageCount?: number;
  request: Record<string, unknown> & SendDestination & { idempotencyKey: string; bindingId?: string;
    expectedRevision?: number; expectedMediaFingerprint?: string; expectedContentVersion?: string };
}
export interface PendingBridgeSubmission { schemaVersion: 1; action: PreparedBridgeAction; taskId?: string }
export interface BridgePendingStorage {
  read(): unknown;
  write(value: PendingBridgeSubmission): void;
  remove(expectedKey: string): void;
}
interface BridgeStatus {
  installed: boolean;
  connected: boolean;
  reason?: string;
  bindings: BridgeBinding[];
  activeTask?: BridgeTask;
  editContext?: { bindingId: string; nonce: string };
}
const terminal = new Set(['completed', 'failed', 'cancelled', 'outcome-unknown']);
const phaseLabels: Record<string, string> = {
  queued: '正在排队…', preparing: '正在准备…', rendering: '正在渲染…', validating: '正在检查视频…',
  applying: '正在发送到达芬奇…', completed: '任务已完成', failed: '任务失败',
  cancelled: '任务已取消', 'outcome-unknown': '任务结果尚未确认', cancelling: '正在取消…',
};
const taskError = (task: BridgeTask) => typeof task.error === 'string' ? task.error
  : task.error?.message || task.message || tr(phaseLabels[task.phase] || '发送失败');

function taskBindingIds(task: BridgeTask): string[] {
  return [...new Set([task.request?.bindingId,
    ...(task.request?.targets ?? []).map(target => target.bindingId),
    ...(task.journal?.legacy?.replacements ?? []).map(item => item.oldBindingId)]
    .filter((id): id is string => typeof id === 'string' && id.length > 0))];
}
function fixedSendDestination(task: BridgeTask): SendDestination | undefined {
  return [task.request, task.journal?.send].find(value => value?.scope?.databaseId && value.scope.projectId
    && value.timelineId && value.expectedTimelineFingerprint && Number.isSafeInteger(value.track) && value.track! > 0
    && Number.isSafeInteger(value.recordFrame) && value.recordFrame! >= 0);
}
function validPreparedAction(input: unknown): input is PreparedBridgeAction {
  const value = input as PreparedBridgeAction | undefined, body = value?.request;
  if (!value || typeof value.title !== 'string' || typeof value.message !== 'string' || typeof value.target?.projectName !== 'string'
    || !body || typeof body.idempotencyKey !== 'string' || !body.idempotencyKey || typeof body.expectedContentVersion !== 'string' || !body.expectedContentVersion) return false;
  if (value.command === 'send') return Boolean(fixedSendDestination({ taskId: '', phase: '', request: body }) && body.outputSpec);
  return value.command === 'update' && typeof body.bindingId === 'string' && Boolean(body.bindingId) && typeof body.expectedMediaFingerprint === 'string'
    && Boolean(body.expectedMediaFingerprint) && Number.isSafeInteger(body.expectedRevision) && body.expectedRevision! > 0;
}
function readPending(storage?: BridgePendingStorage): { value?: PendingBridgeSubmission; error?: string } {
  try {
    const value = storage?.read() as PendingBridgeSubmission | undefined;
    if (value === undefined) return {};
    if (!value || value.schemaVersion !== 1 || !validPreparedAction(value.action) || value.taskId !== undefined && (typeof value.taskId !== 'string' || !value.taskId)) throw new Error(tr('未确认请求的恢复记录无效，请检查本机桥接状态。'));
    return { value };
  } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
}
function bindingLabel(binding: BridgeBinding, bindings: BridgeBinding[]) {
  return binding.name || tr('达芬奇素材 {0}', [bindings.findIndex(value => value.id === binding.id) + 1]);
}
/** Discovering a source task does not grant control over another destination. */
function describeTaskScope(task: BridgeTask, selected: BridgeBinding | undefined, bindings: BridgeBinding[]) {
  const ids = taskBindingIds(task), targets = task.request?.targets ?? [];
  const multiple = ids.length > 1 || targets.length > 1;
  const direct = ['update', 'apply', 'restore'].includes(task.operation ?? '') && Boolean(selected)
    && task.request?.bindingId === selected?.id;
  const singleBatch = ['sync', 'prepare'].includes(task.operation ?? '') && Boolean(selected)
    && targets.length === 1 && targets[0]?.bindingId === selected?.id;
  const destination = task.operation === 'send' && !multiple && ids.length === 0 ? fixedSendDestination(task) : undefined;
  const canControl = !multiple && Boolean(direct || singleBatch || destination);
  const names = ids.map(id => bindings.find(value => value.id === id)).filter((value): value is BridgeBinding => Boolean(value))
    .map(value => bindingLabel(value, bindings));
  const label = task.operation === 'render' ? tr('源工程的视频生成任务')
    : multiple ? tr('此任务涉及 {0} 个目标', [Math.max(ids.length, targets.length)])
    : task.operation === 'send' ? [tr('发送新素材'), destination ? 'V' + destination.track : undefined,
      destination ? tr('第 {0} 帧', [destination.recordFrame!]) : undefined].filter(Boolean).join(' · ')
    : names.length ? names.join(' · ') : tr('同一源工程的其他任务');
  const observation = canControl ? '' : selected && !multiple && task.operation !== 'render'
    ? tr('当前所选：{0}；这里只查看任务状态。', [bindingLabel(selected, bindings)]) : tr('这里只查看完整任务状态。');
  return { canControl, label: [label, observation].filter(Boolean).join(' · ') };
}

/** The local product owns Resolve communication; Studio only supplies its action slot. */
export function DavinciExportActions({ context, request, sourceVersion, pendingStorage }: { context: StudioExportActionContext; request: StudioRequest; sourceVersion?: string; pendingStorage?: BridgePendingStorage }) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const [restored] = useState(() => readPending(pendingStorage));
  const pendingSubmission = useRef(restored.value);
  const [hasPendingSubmission, setHasPendingSubmission] = useState(Boolean(restored.value));
  const [pendingNotFound, setPendingNotFound] = useState(false);
  const restoreOnOpen = useRef(Boolean(restored.value));
  const retainPending = (value: PendingBridgeSubmission) => {
    pendingStorage?.write(value);
    pendingSubmission.current = value; setHasPendingSubmission(true);
  };
  const clearPending = (key: string) => {
    if (pendingSubmission.current?.action.request.idempotencyKey !== key) return;
    // A retained terminal record remains queryable if storage cleanup fails.
    try { pendingStorage?.remove(key); } catch { /* Never turn a known result into a second submission. */ }
    pendingSubmission.current = undefined; setHasPendingSubmission(false); setPendingNotFound(false);
  };
  const [status, setStatus] = useState<BridgeStatus>();
  const [connectionError, setConnectionError] = useState(restored.error ?? '');
  const [task, setTask] = useState<BridgeTask | undefined>(() => restored.value?.taskId ? { taskId: restored.value.taskId, operation: restored.value.action.command, request: restored.value.action.request, phase: 'outcome-unknown' } : undefined);
  const [starting, setStarting] = useState(false);
  const [confirmation, setConfirmation] = useState<PreparedBridgeAction>();
  const confirmResult = useRef<((confirmed: boolean) => void) | undefined>(undefined);
  const [inspection, setInspection] = useState<{ key: string; value?: BridgeInspection; error?: string }>();
  const [inspectionRetry, retryInspection] = useState(0);
  const finishConfirmation = (confirmed: boolean) => {
    const settle = confirmResult.current; confirmResult.current = undefined;
    setConfirmation(undefined); settle?.(confirmed);
  };
  const [selected, setSelected] = useState('');
  const selectedRef = useRef('');
  const selectBinding = (id: string) => { selectedRef.current = id; setSelected(id); };
  const latestContext = useRef(context); latestContext.current = context;
  const locallySubmittedTask = useRef<string | undefined>(restored.value?.taskId);
  const appliedEditContext = useRef<string | undefined>(undefined);
  const [uncertain, setUncertain] = useState(Boolean(restored.value || restored.error));
  const [cancelRequested, setCancelRequested] = useState(false);
  const sidebarPreference = 'mh.davinci.sidebar-hint.dismissed.v1';
  const [sidebarDismissed, setSidebarDismissed] = useState(() => {
    try { return localStorage.getItem(sidebarPreference) === 'true'; } catch { return false; }
  });
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideHtml, setGuideHtml] = useState('');
  const [guideError, setGuideError] = useState('');
  const [guideLoading, setGuideLoading] = useState(false);
  const submitting = useRef(false);
  const activeTask = useRef<BridgeTask | undefined>(undefined);
  activeTask.current = task;
  const waiters = useRef(new Map<string, { resolve(): void; reject(error: Error): void }>());
  const live = useRef(true);
  const guideVersion = useRef(0);
  const openSidebarGuide = async (reload = false) => {
    setGuideOpen(true);
    if (!reload && (guideHtml || guideLoading)) return;
    const version = ++guideVersion.current;
    setGuideLoading(true); setGuideError('');
    try {
      const guide = await request<{ html: string }>('bridge/davinci/sidebar-guide', { inline: true, locale });
      if (!guide.html) throw new Error(tr('图文步骤暂不可用，请更新桥接组件后重试。'));
      if (live.current && version === guideVersion.current) setGuideHtml(guide.html);
    } catch (error) {
      if (live.current && version === guideVersion.current) setGuideError(error instanceof Error ? error.message : String(error));
    } finally { if (live.current && version === guideVersion.current) setGuideLoading(false); }
  };
  useEffect(() => {
    ++guideVersion.current;
    setGuideHtml(''); setGuideLoading(false); setGuideError('');
    if (guideOpen) void openSidebarGuide(true);
  }, [locale]);
  const dismissSidebarHint = () => {
    setSidebarDismissed(true);
    try { localStorage.setItem(sidebarPreference, 'true'); } catch { /* Dismiss for this view when storage is unavailable. */ }
  };
  const idempotency = useRef<string | undefined>(restored.value?.action.request.idempotencyKey);
  const awaitingAcknowledgement = useRef(Boolean(restored.value && !restored.value.taskId));
  const refreshing = useRef(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const observe = useRef(context.observe); observe.current = context.observe;
  const publishTask = (value: BridgeTask | undefined) => {
    if (activeTask.current?.taskId !== value?.taskId) setCancelRequested(false);
    activeTask.current = value; setTask(value);
    // Every accepted terminal read releases observation, including hydration
    // and explicit recovery queries that can finish before the next poll.
    if (value && terminal.has(value.phase)) {
      const waiter = waiters.current.get(value.taskId); waiters.current.delete(value.taskId);
      if (value.phase === 'completed' || value.phase === 'cancelled') waiter?.resolve();
      else waiter?.reject(new Error(taskError(value)));
    }
    const pending = pendingSubmission.current;
    if (value && pending && (value.taskId === pending.taskId || value.taskId === locallySubmittedTask.current)) {
      if (['completed', 'failed', 'cancelled'].includes(value.phase)) clearPending(pending.action.request.idempotencyKey);
      else {
        const accepted = { ...pending, taskId: value.taskId };
        pendingSubmission.current = accepted;
        try { pendingStorage?.write(accepted); } catch { /* The original key is already durable. */ }
      }
    }
    const inserted = value?.taskId === locallySubmittedTask.current && value?.phase === 'completed' && value.operation === 'send'
      ? value.results?.[0]?.bindingId : undefined;
    if (inserted) selectBinding(inserted);
  };
  const waitForTask = (id: string) => {
    const value = activeTask.current;
    if (value?.taskId === id && terminal.has(value.phase)) return value.phase === 'completed' || value.phase === 'cancelled'
      ? Promise.resolve() : Promise.reject(new Error(taskError(value)));
    return new Promise<void>((resolve, reject) => { waiters.current.set(id, { resolve, reject }); });
  };
  const readStatus = async (signal?: AbortSignal) => {
    const value = await request<BridgeStatus>('bridge/davinci/status', undefined, { signal });
    if (!live.current || signal?.aborted) return value;
    setStatus(value); if (!restored.error) setConnectionError('');
    // Initialize before resuming the task and taking the shared export lock.
    if (!selectedRef.current && !latestContext.current.busy && !submitting.current) {
      const preferred = value.editContext && value.bindings.find(binding => binding.id === value.editContext!.bindingId);
      const ids = value.activeTask ? taskBindingIds(value.activeTask) : [];
      const fallback = value.bindings.length === 1 ? value.bindings[0]
        : ids.length === 1 ? value.bindings.find(binding => binding.id === ids[0]) : undefined;
      const initial = preferred ?? fallback;
      if (initial) selectBinding(initial.id);
      if (preferred) appliedEditContext.current = value.editContext!.nonce;
    }
    // A terminal task must not regress when an older status read arrives. An
    // unresolved task can resume with the same id after explicit host recovery.
    if (!restored.error && !awaitingAcknowledgement.current && value.activeTask && (!pendingSubmission.current || pendingSubmission.current.taskId === value.activeTask.taskId) && (!activeTask.current || (terminal.has(activeTask.current.phase) && value.activeTask.taskId !== activeTask.current.taskId)
      || (activeTask.current.phase === 'outcome-unknown' && value.activeTask.phase !== activeTask.current.phase))) {
      publishTask(value.activeTask);
      setUncertain(value.activeTask.phase === 'outcome-unknown');
    }
    return value;
  };
  useEffect(() => {
    live.current = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (document.visibilityState !== 'hidden' && !submitting.current && (!activeTask.current || terminal.has(activeTask.current.phase))) {
        try {
          await readStatus(controller.signal);
          if (!controller.signal.aborted && restoreOnOpen.current) { restoreOnOpen.current = false; await refreshStatus(); }
        }
        catch (cause) { if (!controller.signal.aborted) setConnectionError(cause instanceof Error ? cause.message : String(cause)); }
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 3000);
    };
    void refresh();
    return () => {
      live.current = false; controller.abort(); clearTimeout(timer);
      for (const waiter of waiters.current.values()) waiter.reject(new Error('发送状态页面已关闭，请重新打开导出面板查看。'));
      waiters.current.clear();
      const settle = confirmResult.current; confirmResult.current = undefined; settle?.(false);
    };
  }, [request]);
  const working = Boolean(task && !terminal.has(task.phase));
  useEffect(() => {
    if (!task || terminal.has(task.phase)) return;
    const id = task.taskId, controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await request<BridgeTask>('bridge/davinci/task', { taskId: id }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        publishTask(value); setConnectionError('');
        if (terminal.has(value.phase)) {
          if (value.phase !== 'outcome-unknown') idempotency.current = undefined;
          if (value.phase === 'outcome-unknown') setUncertain(true);
          void readStatus().catch(() => {});
          return;
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof StudioRequestError && cause.status === 404) {
          const message = tr('发送任务记录不可用，请先检查达芬奇中的素材。');
          publishTask({ ...activeTask.current, taskId: id, phase: 'outcome-unknown', error: message }); setUncertain(true);
          return;
        }
        // Read failures do not mean the host cancelled or failed the mutation.
        setConnectionError(tr('连接暂时中断，正在确认发送状态…'));
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 750);
    };
    timer = setTimeout(() => void poll(), 50);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [task?.taskId, working, request]);
  useEffect(() => {
    if (!task || !working || submitting.current) return;
    // Reopening the export view resumes observation of the existing task. It
    // must not enable another export or submit the mutation again.
    submitting.current = true;
    void observe.current(() => waitForTask(task.taskId))
      .catch(cause => { if (live.current) setConnectionError(cause instanceof Error ? cause.message : String(cause)); })
      .finally(() => { submitting.current = false; });
  }, [task?.taskId, working]);

  const bindings = status?.bindings ?? [];
  const linked = bindings.length > 0;
  const binding = bindings.length === 1 ? bindings[0] : bindings.find(value => value.id === selected);
  const busy = context.busy || starting || working || Boolean(confirmation);
  useEffect(() => {
    const preferred = status?.editContext;
    if (!preferred || busy || submitting.current || preferred.nonce === appliedEditContext.current || !bindings.some(value => value.id === preferred.bindingId)) return;
    appliedEditContext.current = preferred.nonce; selectBinding(preferred.bindingId);
  }, [status?.editContext?.nonce, status?.editContext?.bindingId, status?.bindings, busy]);
  const taskScope = task ? describeTaskScope(task, binding, bindings) : undefined;
  const canCancel = working && !uncertain && Boolean(taskScope?.canControl);
  const inspectionKey = JSON.stringify([binding?.id, binding?.revision, sourceVersion, inspectionRetry]);
  const confirmedState = inspection?.key === inspectionKey ? inspection : undefined;
  useEffect(() => {
    const controller = new AbortController();
    if (!binding || !status?.connected || working || starting || confirmation || context.busy || context.hasPendingEdits || uncertain) return () => controller.abort();
    const id = binding.id, key = inspectionKey;
    setInspection(undefined);
    const timer = setTimeout(() => {
      void request<BridgeInspection>('bridge/davinci/inspect', { bindingId: id, mode: 'status' }, { signal: controller.signal })
        .then(value => {
          if (!controller.signal.aborted && live.current) {
            if (value.binding?.id !== id) throw new Error(tr('无法核对已应用版本，请刷新后重试。'));
            setInspection({ key, value });
          }
        })
        .catch(cause => { if (!controller.signal.aborted && live.current) setInspection({ key, error: cause instanceof Error ? cause.message : String(cause) }); });
    }, 200);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [binding?.id, binding?.revision, inspectionKey, status?.connected, working, starting, Boolean(confirmation), context.busy, context.hasPendingEdits, uncertain, task?.phase, request]);
  const video = context.options.format==='mp4' && (!context.options.codec||context.options.codec==='h264') || context.options.format==='mov' && (!context.options.codec||context.options.codec==='prores-4444'||context.options.codec==='prores-4444-xq');
  const submitConfirmed = async (prepared: PreparedBridgeAction, retry: boolean) => {
    awaitingAcknowledgement.current = true; setPendingNotFound(false);
    let created: BridgeTask;
    try {
      created = await request<BridgeTask>(`bridge/davinci/${prepared.command}`, prepared.request);
      awaitingAcknowledgement.current = false;
    } catch (cause) {
      if (!retry && cause instanceof StudioRequestError && cause.status >= 400 && cause.status < 500) {
        clearPending(prepared.request.idempotencyKey); idempotency.current = undefined; awaitingAcknowledgement.current = false;
      } else setUncertain(true);
      throw cause;
    }
    if (!live.current) return;
    locallySubmittedTask.current = created.taskId;
    publishTask(created); setStarting(false); setUncertain(created.phase === 'outcome-unknown');
    if (terminal.has(created.phase)) {
      if (created.phase !== 'outcome-unknown') idempotency.current = undefined;
      void readStatus().catch(() => {});
      if (created.phase === 'completed' || created.phase === 'cancelled') return;
      throw new Error(taskError(created));
    }
    await waitForTask(created.taskId);
    idempotency.current = undefined;
  };
  const retryPending = async () => {
    const pending = pendingSubmission.current;
    if (!pending || pending.taskId || !pendingNotFound || submitting.current || context.busy || working || refreshing.current) return;
    submitting.current = true; setStarting(true); setConnectionError('');
    try { await context.observe(async () => {
      try { await submitConfirmed(pending.action, true); }
      catch (cause) { if (live.current) setConnectionError(cause instanceof Error ? cause.message : String(cause)); throw cause; }
    }); }
    catch (cause) { if (live.current) setConnectionError(cause instanceof Error ? cause.message : String(cause)); }
    finally { submitting.current = false; if (live.current) setStarting(false); }
  };
  const send = async (mode: 'update' | 'new' = 'update') => {
    if (submitting.current || busy || !status?.installed || !status.connected || !video || uncertain || (mode === 'update' && bindings.length > 1 && !binding)) return;
    const target = mode === 'new' ? undefined : binding, operation = target ? 'update' : 'send';
    submitting.current = true; setStarting(true); setCancelRequested(false); setConnectionError('');
    idempotency.current ??= randomUuid();
    let submitted = false;
    try {
      await context.run(async options => {
        try {
          const prepared = await request<PreparedBridgeAction>('bridge/davinci/action-prepare', {
            operation, idempotencyKey: idempotency.current, ...(target ? { bindingId: target.id } : { export: options }),
          });
          if (!live.current) return;
          if (!validPreparedAction(prepared) || prepared.command !== operation || prepared.request.idempotencyKey !== idempotency.current
            || operation === 'update' && prepared.request.bindingId !== target?.id) throw new Error(tr('目标信息不完整，请重新准备。'));
          setStarting(false);
          const confirmed = await new Promise<boolean>(resolve => { confirmResult.current = resolve; setConfirmation(prepared); });
          if (!confirmed || !live.current) return;
          setStarting(true);
          retainPending({ schemaVersion: 1, action: structuredClone(prepared) });
          submitted = true;
          await submitConfirmed(prepared, false);
        } catch (cause) {
          if (live.current) setConnectionError(cause instanceof Error ? cause.message : String(cause));
          throw cause;
        }
      });
    } catch (cause) {
      if (live.current) setConnectionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (!submitted) idempotency.current = undefined;
      submitting.current = false; if (live.current) setStarting(false);
    }
  };
  const cancel = async () => {
    if (!task || !canCancel || cancelRequested) return;
    setCancelRequested(true);
    try { await request('bridge/davinci/cancel', { taskId: task.taskId }); }
    catch (cause) { setCancelRequested(false); setConnectionError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const refreshStatus = async () => {
    if (restored.error || refreshing.current) return;
    if (!uncertain) {
      setInspection(undefined); retryInspection(value => value + 1);
      void readStatus().catch(cause => { if (live.current) setConnectionError(cause instanceof Error ? cause.message : String(cause)); });
      return;
    }
    const previousTask = activeTask.current, key = idempotency.current;
    const ownPendingRequest = awaitingAcknowledgement.current;
    const lookupByKey = ownPendingRequest || !previousTask;
    const current = () => live.current && activeTask.current === previousTask && (!lookupByKey || idempotency.current === key);
    refreshing.current = true; setRefreshingStatus(true);
    try {
      const value = await request<BridgeTask>('bridge/davinci/task', lookupByKey ? { idempotencyKey: key } : { taskId: previousTask!.taskId });
      if (!current()) return;
      if (ownPendingRequest || pendingSubmission.current?.taskId === value.taskId) locallySubmittedTask.current = value.taskId;
      setPendingNotFound(false);
      awaitingAcknowledgement.current = false;
      publishTask(value); setConnectionError(''); setUncertain(value.phase === 'outcome-unknown');
      if (terminal.has(value.phase) && value.phase !== 'outcome-unknown') { idempotency.current = undefined; void readStatus().catch(() => {}); }
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof StudioRequestError && cause.status === 404) {
        if (!lookupByKey) setConnectionError(tr('发送任务记录不可用，请先检查达芬奇中的素材。'));
        else {
          setPendingNotFound(true); setUncertain(true);
          setConnectionError(tr('尚未找到原请求。可继续查询，或使用相同请求重试。'));
        }
      } else setConnectionError(cause instanceof Error ? cause.message : String(cause));
    } finally { refreshing.current = false; if (live.current) setRefreshingStatus(false); }
  };
  // Retain terminal tasks for late-response protection, not version evidence.
  const inspected = confirmedState?.value;
  const versionMessage = context.hasPendingEdits ? tr('有修改未更新')
    : confirmedState?.error || inspected?.error?.message
    || (!inspected ? tr('正在核对已应用版本…')
      : inspected.state === 'source-missing' ? tr('找不到源工程，请重新定位。')
      : inspected.state === 'unsupported' ? tr('当前剪辑包含尚未支持的处理。')
      : inspected.state === 'stale' || inspected.binding?.appliedContentVersion && inspected.current?.contentVersion
        && inspected.binding.appliedContentVersion !== inspected.current.contentVersion ? tr('有修改未更新')
      : ['ready-preview', 'ready-final'].includes(inspected.state)
        && inspected.binding?.appliedContentVersion === inspected.current?.contentVersion
        && inspected.current?.contentVersion && inspected.actual?.associationVerified === true ? tr('达芬奇已更新')
      : tr('当前视频尚未核验，请先检查关联。'));
  const scopeMessage = tr('更新会影响此素材在当前达芬奇工程中的全部引用。');
  const bindingMessage = binding ? [bindingLabel(binding, bindings), versionMessage, scopeMessage].join(' · ') : '';
  const showTask = Boolean(task && (working || uncertain || task.phase === 'failed' || task.phase === 'cancelled'));
  const showSidebarHint = !sidebarDismissed && task?.phase === 'completed' && task.operation === 'send'
    && task.taskId === locallySubmittedTask.current && task.results?.some(result => result.bindingId);
  const taskMessage = task ? [taskScope?.label,
    task.phase === 'failed' ? taskError(task) : tr(phaseLabels[task.phase] || task.message || '正在处理…')].filter(Boolean).join(' · ') : '';
  const inspectionFailed = Boolean(confirmedState?.error || inspected?.error);
  const message = connectionError ? [(working || uncertain) && !awaitingAcknowledgement.current ? taskScope?.label : undefined, connectionError].filter(Boolean).join(' · ')
    : uncertain ? [awaitingAcknowledgement.current ? undefined : taskScope?.label, tr('发送结果尚未确认，请检查连接后刷新状态。')].filter(Boolean).join(' · ')
    : starting ? tr('正在准备…') : showTask ? taskMessage
    : status?.installed && !status.connected ? tr('请打开达芬奇并选择目标时间线；若仍无法连接，请检查桥接组件。')
    : !video && status?.installed ? tr('请选择视频格式后发送到达芬奇。')
    : task?.phase === 'completed' && task.operation === 'render' ? tr('视频生成任务已完成；该任务未执行达芬奇更新。')
    : bindingMessage || (task?.phase === 'completed' ? tr(task.operation === 'send' ? '发送已完成，正在核对关联…' : '任务已完成') : '');
  return <>
    <div className="studio-export-destination">
      {status?.installed && <>
        {bindings.length > 1 && <Select value={selected} disabled={busy} onValueChange={selectBinding}>
          <SelectTrigger data-telemetry-id="export.bridge.binding" aria-label={tr('选择要更新的达芬奇素材')} title={binding?.name}><SelectValue placeholder={tr('选择要更新的素材')}/></SelectTrigger>
          <SelectContent>{bindings.map((value, index) => <SelectItem data-telemetry-id="export.bridge.binding.choice" key={value.id} value={value.id}>{value.name || tr('达芬奇素材 {0}', [index + 1])}</SelectItem>)}</SelectContent>
        </Select>}
        <Button type="button" variant="outline" className="studio-export-action" data-telemetry-id="export.bridge.davinci" disabled={busy || !status.connected || !video || uncertain || (bindings.length > 1 && !binding)} onClick={() => void send()}>
          {linked ? <RefreshCw size={15}/> : <Send size={15}/>}{tr(starting ? '正在准备…' : working ? phaseLabels[task!.phase] || '正在处理…' : linked ? '更新到达芬奇' : '发送到达芬奇')}
        </Button>
        {linked && <DropdownMenu><DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="icon" className="studio-export-destination-menu" aria-label={tr('达芬奇发送选项')} data-telemetry-id="export.bridge.davinci.options" disabled={busy || !status.connected || !video || uncertain}><ChevronDown size={14}/></Button>
        </DropdownMenuTrigger><DropdownMenuContent align="end">
          <DropdownMenuItem data-telemetry-id="export.bridge.davinci.new" onSelect={() => void send('new')}><Send size={14}/>{tr('发送为新素材')}</DropdownMenuItem>
        </DropdownMenuContent></DropdownMenu>}
      </>}
      <Popover><PopoverTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={tr('关于达芬奇桥接')} data-telemetry-id="export.bridge.info"><Info size={15}/></Button></PopoverTrigger>
        <PopoverContent className="studio-export-destination-help" align="end"><p>{tr(status?.installed ? linked ? '更新会沿用达芬奇素材的规格。当前导出设置用于本地导出或发送为新素材。' : '修改完成后，在这里将渲染好的视频发送或更新到达芬奇。' : '安装可选的达芬奇组件后，这里会显示发送按钮。')}</p>{!status?.installed ? <code>mh bridge davinci install</code>
          : <Button data-telemetry-id="export.bridge.sidebar-guide" type="button" variant="ghost" onClick={() => void openSidebarGuide()}>{tr('添加侧栏入口 · 图文步骤')}</Button>}</PopoverContent>
      </Popover>
      {canCancel && <Button data-telemetry-id="export.bridge.cancel" type="button" variant="ghost" disabled={cancelRequested} onClick={() => void cancel()}>{tr(cancelRequested ? '正在取消…' : '取消发送')}</Button>}
      {uncertain && hasPendingSubmission && pendingNotFound && !pendingSubmission.current?.taskId && <Button data-telemetry-id="export.bridge.retry-submit" type="button" variant="ghost" disabled={busy || refreshingStatus} onClick={() => void retryPending()}>{tr('重试原请求')}</Button>}
      {(uncertain || inspectionFailed) && <Button data-telemetry-id="export.bridge.refresh" type="button" variant="ghost" disabled={refreshingStatus} onClick={() => void refreshStatus()}>{tr('刷新状态')}</Button>}
    </div>
    {message && <span className="studio-export-destination-status" role="status" aria-live="polite" data-state={connectionError || uncertain || task?.phase === 'failed' || inspectionFailed ? 'error' : 'ready'}>
      {message}{working && task?.progress && task.progress.total > 1 ? ` ${Math.round(task.progress.completed / task.progress.total * 100)}%` : ''}
    </span>}
    {showSidebarHint && <aside aria-label={tr('添加侧栏编辑入口')} className="studio-bridge-hint">
      <strong>{tr('添加侧栏编辑入口（可选）')}</strong>
      <p>{tr('素材已发送并关联工程。在达芬奇「特效库」搜索 MotionHarness 桥接组件，将效果拖到这个动效片段，即可从右侧检查器打开工程。')}</p>
      <Button data-telemetry-id="export.bridge.sidebar-guide.open" type="button" variant="outline" onClick={() => void openSidebarGuide()}>{tr('查看图文步骤')}</Button>
      <Button data-telemetry-id="export.bridge.sidebar-guide.dismiss" type="button" variant="ghost" onClick={dismissSidebarHint}>{tr('不再提示')}</Button>
    </aside>}
    <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
      <DialogContent className="studio-bridge-guide">
        <DialogTitle>{tr('添加侧栏编辑入口')}</DialogTitle>
        <DialogDescription>{tr('通过特效库添加即可；不添加也能从达芬奇固定菜单打开工程。')}</DialogDescription>
        {guideLoading && <p role="status">{tr('正在加载图文步骤…')}</p>}
        {guideError && <div role="alert"><p>{guideError}</p><Button data-telemetry-id="export.bridge.sidebar-guide.retry" type="button" variant="outline" onClick={() => void openSidebarGuide()}>{tr('重试')}</Button></div>}
        {guideHtml && <iframe title={tr('侧栏入口图文步骤')} srcDoc={guideHtml} sandbox=""/>}
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(confirmation)} onOpenChange={open => { if (!open) finishConfirmation(false); }}>
      <DialogContent>
        <DialogTitle>{confirmation ? tr(confirmation.title) : undefined}</DialogTitle>
        <DialogDescription>{confirmation ? tr(confirmation.message) : undefined}</DialogDescription>
        {confirmation && <div className="studio-export-summary">
          <b>{confirmation.target.projectName}</b>
          <span>{[confirmation.target.timelineName, confirmation.target.mediaName,
            confirmation.target.track === undefined ? undefined : `V${confirmation.target.track}`,
            confirmation.target.timecode ?? (confirmation.target.recordFrame === undefined ? undefined : tr('第 {0} 帧', [confirmation.target.recordFrame]))].filter(Boolean).join(' · ')}</span>
          {confirmation.command === 'update' && <small>{tr('更新会影响此素材在当前达芬奇工程中的全部引用。')}</small>}
        </div>}
        <DialogFooter>
          <Button data-telemetry-id="export.bridge.dismiss-confirmation" type="button" variant="outline" onClick={() => finishConfirmation(false)}>{tr('取消')}</Button>
          <Button type="button" data-telemetry-id="export.bridge.davinci.confirm" onClick={() => finishConfirmation(true)}>{tr(confirmation?.command === 'update' ? '确认更新到达芬奇' : '确认发送到达芬奇')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
