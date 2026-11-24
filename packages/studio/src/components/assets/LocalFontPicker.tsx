import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "react";
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@motionharness/ui/popover";
import { CornerFrame } from "@motionharness/ui/decoration";
import { FieldGroup } from "@motionharness/ui/field";

export interface LocalFont {
  fullName: string;
  postscriptName: string;
  family: string;
  style: string;
  blob(): Promise<Blob>;
}
export async function queryDeviceFonts(): Promise<LocalFont[]> {
  const host = window as Window & { queryLocalFonts?: () => Promise<LocalFont[]> };
  if (!host.queryLocalFonts) throw new Error("当前浏览器不支持读取本机字体，请使用文件替换导入字体。");
  try { return await host.queryLocalFonts(); }
  catch { throw new Error("未能读取本机字体，请允许字体访问，或使用文件替换导入字体。"); }
}

/** Persist the font bytes, never just a machine-specific CSS family name. */
export function LocalFontPicker({ disabled, contextKey, onChoose, onImport, query = queryDeviceFonts }: {
  disabled: boolean;
  contextKey: string;
  onChoose(file: File): Promise<void>;
  onImport?(): void;
  query?: () => Promise<LocalFont[]>;
}) {
  const {text:tr}=useStudioI18n();
  const [open, setOpen] = useState(false), [fonts, setFonts] = useState<LocalFont[]>([]),
    [search, setSearch] = useState(""), [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false), [error, setError] = useState("");
  const epoch = useRef(0), submitting = useRef(false);
  useEffect(() => {
    epoch.current++; setOpen(false); setError(""); setLoading(false); setBusy(false);
    return () => { epoch.current++; };
  }, [contextKey, disabled]);
  async function load() {
    const token = ++epoch.current;
    setLoading(true); setSearch(""); setError(""); setFonts([]);
    try {
      const result = await query();
      if (token === epoch.current) setFonts(result.sort((a, b) => a.fullName.localeCompare(b.fullName)));
    } catch (cause) { if (token === epoch.current) setError(String(cause instanceof Error ? cause.message : cause)); }
    finally { if (token === epoch.current) setLoading(false); }
  }
  async function choose(font: LocalFont) {
    if (disabled || busy) return;
    const token = epoch.current;
    setBusy(true); setError("");
    try {
      const blob = await font.blob();
      if (token !== epoch.current) return;
      // The importer identifies the actual SFNT/WOFF signature; preserve those bytes.
      submitting.current = true;
      await onChoose(new File([blob], `${font.postscriptName.replace(/[^a-zA-Z0-9_-]/g, "_") || "local-font"}.otf`, { type: blob.type || "font/otf" }));
      if (token === epoch.current) setOpen(false);
    } catch (cause) { if (token === epoch.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { submitting.current = false; if (token === epoch.current) setBusy(false); }
  }
  const matching = fonts.filter(font => `${font.fullName} ${font.family} ${font.style}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  return <Popover open={open} onOpenChange={next => { if (!next && submitting.current) return; setOpen(next); if (!next) { epoch.current++; setLoading(false); setBusy(false); } }}>
    <PopoverTrigger asChild><Button data-telemetry-id="components.assets.local-font-picker.button.001" size="sm" variant="outline" disabled={disabled || busy} onClick={() => void load()}>{tr("本机字体")}</Button></PopoverTrigger>
    <CornerFrame asChild tone="neutral" surface><FieldGroup asChild variant="inset"><PopoverContent className="studio-asset-picker-popover" align="end">
      <Input data-telemetry-id="assets.font.search" aria-label={tr("搜索本机字体")} placeholder={tr("搜索字体名称或样式")} value={search} onChange={event => setSearch(event.target.value)} />
      <p className="studio-field-description">{tr("选择后将字体原件保存到工程，便于重开和导出。")}</p>
      {error && <p role="alert">{tr(error)}</p>}
      <div className="studio-asset-picker-list">
        {loading ? <p role="status">{tr("正在等待字体访问；如未出现授权提示，可改用字体文件。")}</p> : matching.slice(0, 100).map(font => <Button data-telemetry-id="components.assets.local-font-picker.button.002"
          key={font.postscriptName} variant="ghost" disabled={disabled || busy} onClick={() => void choose(font)}>
          {font.fullName} · {font.style}
        </Button>)}
        {!loading && !matching.length && !error && <p>{tr("没有匹配的字体。")}</p>}
        {matching.length > 100 && <p>{tr("显示前 100 项，请搜索缩小范围。")}</p>}
      </div>
      {busy && <p role="status">{tr("正在导入字体…")}</p>}
      {onImport && <Button data-telemetry-id="components.assets.local-font-picker.button.003" variant="outline" size="sm" disabled={disabled || busy} onClick={() => { epoch.current++; setOpen(false); onImport(); }}>{tr("改用字体文件")}</Button>}
    </PopoverContent></FieldGroup></CornerFrame>
  </Popover>;
}
