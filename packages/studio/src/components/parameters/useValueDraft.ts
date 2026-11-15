import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {useEditContext, type EditContextSource} from './edit-context.js';
const noSubscription = () => () => {};
const idleSnapshot = () => null;
export interface ValueEditorProps<T> {
  value: T;
  contextKey: EditContextSource;
  resetToken?: string | number;
  disabled?: boolean;
  mixed?: boolean;
  label: string;
  onStart?(): void;
  onPreview?(value: T | undefined): void;
  onCommit(value: T): Promise<void>;
}
/** Text is local until a single explicit commit. Other fields may update while
 * editing; only this field's source/time/value fingerprint invalidates the draft. */
export function useValueDraft<T>(
  options: ValueEditorProps<T> & {
    format(value: T): string;
    parse(text: string): T;
  },
) {
  const editContext = useEditContext(options.contextKey);
  const contextKey = editContext.read;
  const previousReset = useRef(options.resetToken);
  const current = useRef(options);
  current.current = options;
  const [draft, setDraft] = useState<{
      text: string;
      context: string;
      dirty: boolean;
    } | null>(null),
    [error, setError] = useState<string>(),
    [pending, setPending] = useState(false);
  // Only an active draft/pending write needs a render when time alone changes.
  const observing = Boolean(draft || pending) && editContext;
  const observedContext = useSyncExternalStore(observing ? observing.subscribe : noSubscription,
    observing ? observing.read : idleSnapshot, observing ? observing.read : idleSnapshot);
  const draftRef = useRef(draft),
    pendingRef = useRef(false);
  draftRef.current = draft;
  const assign = (value: typeof draft) => {
    draftRef.current = value;
    setDraft(value);
  };
  const discard = () => {
    assign(null);
    setError(undefined);
    current.current.onPreview?.(undefined);
  };
  useEffect(() => {
    const active = draftRef.current;
    if (active && active.context !== contextKey()) {
      discard();
      if (active.dirty && !pendingRef.current)
        setError("参数或时间已变化，已取消本次输入");
    }
  }, [options.contextKey, observedContext]);
  useEffect(() => {
    if (previousReset.current !== options.resetToken) {
      previousReset.current = options.resetToken;
      discard();
    }
  }, [options.resetToken]);
  useEffect(() => () => current.current.onPreview?.(undefined), []);
  const begin = () => {
    if (current.current.disabled || pendingRef.current) return;
    current.current.onStart?.();
    if (!draftRef.current)
      assign({
        text: current.current.mixed
          ? ""
          : current.current.format(current.current.value),
        context: contextKey(),
        dirty: false,
      });
  };
  const change = (text: string) => {
    if (current.current.disabled || pendingRef.current) return;
    current.current.onStart?.();
    assign({ text, context: contextKey(), dirty: true });
    setError(undefined);
    try {
      current.current.onPreview?.(current.current.parse(text));
    } catch {
      current.current.onPreview?.(current.current.value);
    }
  };
  const commit = async () => {
    const active = draftRef.current,
      config = current.current;
    if (pendingRef.current || !active) return;
    if (
      !active.dirty ||
      config.disabled ||
      active.context !== contextKey()
    ) {
      discard();
      return;
    }
    if (config.mixed && !active.text.trim()) {
      discard();
      return;
    }
    let value: T;
    try {
      value = config.parse(active.text);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    if (
      !config.mixed &&
      JSON.stringify(value) === JSON.stringify(config.value)
    ) {
      discard();
      return;
    }
    pendingRef.current = true;
    setPending(true);
    try {
      await config.onCommit(value);
      if (draftRef.current === active) discard();
    } catch (cause) {
      if (draftRef.current === active)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const cancel = () => {
    if (!pendingRef.current) discard();
  };
  return {
    contextKey,
    text:
      draft?.context === contextKey()
        ? draft.text
        : options.mixed
          ? ""
          : options.format(options.value),
    error,
    pending,
    begin,
    change,
    commit,
    cancel,
    active: Boolean(draft && draft.context === contextKey()),
    dirty: Boolean(draft?.dirty && draft.context === contextKey()),
  };
}
