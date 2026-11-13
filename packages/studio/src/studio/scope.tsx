import { createContext, useContext, useEffect, type ReactNode, type RefObject } from 'react';

export interface StudioScope { root: RefObject<HTMLElement | null> }
const Context = createContext<StudioScope | null>(null);
// Confirming an input or temporarily disabling it can leave focus on body.
// Keep keyboard ownership until the user interacts outside that Studio.
const keyboardOwners = new WeakMap<Document, { roots: Set<HTMLElement>; active: HTMLElement | null }>();
function registerKeyboardOwner(root: HTMLElement) {
  const document = root.ownerDocument;
  let owners = keyboardOwners.get(document);
  if (!owners) {
    owners = { roots: new Set(), active: null };
    keyboardOwners.set(document, owners);
  }
  const registered = owners;
  const interaction = (event: Event) => {
    if (event.type === 'focusin' && event.target === document.body) return;
    registered.active = event.composedPath().find((node): node is HTMLElement => registered.roots.has(node as HTMLElement)) ?? null;
  };
  // One pair of listeners per mounted provider also handles nested/sibling roots:
  // each resolves the same innermost registered owner from the event path.
  registered.roots.add(root);
  document.addEventListener('pointerdown', interaction, true);
  document.addEventListener('focusin', interaction, true);
  if (root.contains(document.activeElement)) registered.active = root;
  return () => {
    document.removeEventListener('pointerdown', interaction, true);
    document.removeEventListener('focusin', interaction, true);
    registered.roots.delete(root);
    if (registered.active === root) registered.active = null;
    if (!registered.roots.size) keyboardOwners.delete(document);
  };
}
export function StudioScopeProvider({ children, root }: StudioScope & { children: ReactNode }) {
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const releaseKeyboard = registerKeyboardOwner(element);
    // Cancel browser zoom before controls/portals can stop propagation. Keep
    // delivering the event so the monitor and timeline own their local zoom.
    const wheel = (event: WheelEvent) => { if (event.ctrlKey || event.metaKey) event.preventDefault(); };
    const pinch = (event: Event) => event.preventDefault();
    const options = { capture: true, passive: false };
    element.addEventListener('wheel', wheel, options);
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) element.addEventListener(type, pinch, options);
    return () => {
      releaseKeyboard();
      element.removeEventListener('wheel', wheel, true);
      for (const type of ['gesturestart', 'gesturechange', 'gestureend']) element.removeEventListener(type, pinch, true);
    };
  }, [root]);
  return <Context.Provider value={{ root }}>{children}</Context.Provider>;
}
export function useStudioScope() { return useContext(Context); }
export function inStudioScope(scope: StudioScope | null, event: Event) {
  if (!scope) return true;
  const root = scope.root.current;
  if (!root) return false;
  if (event.composedPath().includes(root)) return true;
  const document = root.ownerDocument;
  const neutral = event.target === document.body || event.target === document || event.target === document.defaultView;
  return Boolean((event.type === 'keydown' || event.type === 'keyup') && neutral && root.isConnected && keyboardOwners.get(document)?.active === root);
}
