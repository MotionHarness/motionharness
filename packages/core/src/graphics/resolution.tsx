import { createContext, useContext, type ReactNode } from "react";

const RenderPixelRatio = createContext<number | undefined>(undefined);

export function MhRenderResolutionProvider({ pixelRatio, children }: {
  pixelRatio?: number;
  children: ReactNode;
}) {
  const inherited = useContext(RenderPixelRatio);
  const ratio = Number.isFinite(pixelRatio) && pixelRatio! > 0 ? pixelRatio : inherited;
  return <RenderPixelRatio.Provider value={ratio}>{children}</RenderPixelRatio.Provider>;
}

export const useMhRenderPixelRatio = () => useContext(RenderPixelRatio);

export function mhOutputPixelRatio(output: { width: number; height: number }, logical: { width: number; height: number }) {
  return Math.max(output.width / logical.width, output.height / logical.height);
}
