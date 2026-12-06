"use client";

import { createContext, useContext, useLayoutEffect, useState, type HTMLAttributes, type ReactNode } from "react";

export type UiTheme = "dark" | "light";
export type UiLabels = { close: string };

type UiContextValue = {
  theme: UiTheme;
  labels: UiLabels;
  portalContainer: HTMLElement | null;
};

const UiContext = createContext<UiContextValue | null>(null);

/** Provides portal placement and labels; the host owns theme persistence. */
export function UiProvider({ children, theme = "dark", labels, portalContainer }: {
  children: ReactNode;
  theme?: UiTheme;
  labels?: Partial<UiLabels>;
  /** Pass an existing themed UI container, or omit to create a body-level portal. */
  portalContainer?: HTMLElement | null;
}) {
  const [ownedPortal, setOwnedPortal] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (portalContainer !== undefined) return;
    const node = document.createElement("div");
    node.dataset.mhUi = "";
    node.dataset.mhUiPortal = "";
    document.body.append(node);
    setOwnedPortal(node);
    return () => { node.remove(); };
  }, [portalContainer]);

  useLayoutEffect(() => {
    if (ownedPortal) ownedPortal.dataset.mhUiTheme = theme;
  }, [ownedPortal, theme]);

  const value: UiContextValue = {
    theme,
    labels: { close: labels?.close ?? "Close" },
    portalContainer: portalContainer === undefined ? ownedPortal : portalContainer,
  };
  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}

function useUiContext(): UiContextValue {
  const context = useContext(UiContext);
  if (!context) throw new Error("UiProvider is required for MotionHarness UI surfaces and portals");
  return context;
}

export function useUiPortalContainer() { return useUiContext().portalContainer; }
export function useUiLabels() { return useUiContext().labels; }
export function useUiTheme() { return useContext(UiContext)?.theme ?? "dark"; }

/** Applies the shared visual skin only to this subtree. */
export function UiSurface({ children, ...props }: HTMLAttributes<HTMLDivElement>) {
  const { theme } = useUiContext();
  return <div {...props} data-mh-ui="" data-mh-ui-theme={theme}>{children}</div>;
}
