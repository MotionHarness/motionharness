import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "react";
import { assetAccepts, type AssetAccept, type AssetReference } from "@motionharness/sdk";
import { Upload, Type } from "lucide-react";
import {Thumbnail} from '@motionharness/ui/swatch';
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@motionharness/ui/popover";
import { CornerFrame } from "@motionharness/ui/decoration";
import { FieldGroup } from "@motionharness/ui/field";
import { AssetThumbnail } from "./AssetThumbnail.js";
import { LocalFontPicker } from "./LocalFontPicker.js";
import type { AssetCatalogItem, AssetInfo } from "./types.js";

/** Choosing an original changes only this field; global replacement lives in AssetCenter. */
export function AssetPicker({ value, accept = value?.kind ?? 'font', optional = false, label, disabled, contextKey, read, preview, onChoose, onReplace }: {
  value: AssetReference | null;
  accept?: AssetAccept;
  optional?: boolean;
  label: string;
  disabled: boolean;
  contextKey: string;
  read<T>(path: string): Promise<T>;
  preview(hash: string, signal: AbortSignal): Promise<AssetInfo>;
  onChoose(value: AssetReference | null): Promise<void>;
  onReplace(file: File): Promise<void>;
}) {
  const {text:tr}=useStudioI18n();
  const [open, setOpen] = useState(false), [items, setItems] = useState<AssetCatalogItem[]>([]),
    [search, setSearch] = useState(""), [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false), [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  // Preserve the versioned callback from when the system file dialog opened.
  const replacement = useRef(onReplace);
  useEffect(() => { setOpen(false); setError(""); }, [contextKey]);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true); setSearch(""); setError("");
    void read<{ items: AssetCatalogItem[] }>("assets/catalog")
      .then(result => { if (current) setItems(result.items); })
      .catch(cause => { if (current) setError(String(cause)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [open, read]);
  async function run(action: () => Promise<void>) {
    if (disabled || busy) return;
    setBusy(true); setError("");
    try { await action(); setOpen(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  const filtered = items.filter(item => assetAccepts(accept, item.reference.kind) &&
    `${item.label} ${item.tags.join(" ")}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  return <div className="studio-asset-picker" onDragOver={event => {
    if (!disabled && !busy && event.dataTransfer.types.includes("Files")) event.preventDefault();
  }} onDrop={event => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault(); event.stopPropagation();
    const file = event.dataTransfer.files[0];
    if (file) void run(() => onReplace(file));
  }}>
    {value?<AssetThumbnail key={value.$asset} item={{reference:value,label:value.name}} load={preview} locked={disabled} />:<Thumbnail className="studio-asset-thumbnail" title={tr('系统默认字体')}><Type size={22}/></Thumbnail>}
    <div className="studio-asset-picker-controls">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button data-telemetry-id="components.assets.asset-picker.button.001" variant="outline" size="sm" disabled={disabled || busy}
        aria-label={tr("选择{0}素材",[label])} className="studio-asset-picker-current" title={value?.name}>{value?.name??tr('系统默认字体')}</Button></PopoverTrigger>
      <CornerFrame asChild tone="neutral" surface><FieldGroup asChild variant="inset"><PopoverContent className="studio-asset-picker-popover" align="end">
        <Input data-telemetry-id="assets.picker.search" aria-label={tr("搜索可选素材")} placeholder={tr("搜索名称或标签")} value={search} onChange={event => setSearch(event.target.value)} />
        <div className="studio-asset-picker-list" aria-label={tr("{0}可选素材",[label])}>
          {optional&&<Button data-telemetry-id="assets.picker.clear" variant="ghost" disabled={disabled||busy} aria-pressed={value===null} onClick={()=>void run(()=>onChoose(null))}>{tr('系统默认字体')}</Button>}
          {loading ? <p role="status">{tr("正在读取素材…")}</p> : filtered.length ? filtered.map(item =>
            <Button data-telemetry-id="components.assets.asset-picker.button.002" key={item.reference.$asset} variant="ghost" disabled={disabled || busy}
              aria-pressed={item.reference.$asset === value?.$asset} onClick={() => void run(() => onChoose(item.reference))}>
              <AssetThumbnail item={item} load={preview} locked={disabled} /><span>{item.label}</span>
            </Button>) : <p>{tr("没有匹配的素材，可导入本机文件。")}</p>}
        </div>
      </PopoverContent></FieldGroup></CornerFrame>
    </Popover>
    <Button data-telemetry-id="components.assets.asset-picker.button.003" className="studio-asset-picker-replace" variant="outline" size="sm" disabled={disabled || busy} aria-label={tr("导入并替换{0}",[label])}
      onClick={() => { replacement.current = onReplace; input.current?.click(); }}><Upload size={14} />{tr(busy ? "处理中…" : "替换")}</Button>
    <input data-telemetry-id="components.assets.asset-picker.input.001" ref={input} hidden type="file" aria-label={tr("替换{0}文件",[label])}
      accept={[assetAccepts(accept,"audio") ? "audio/wav,audio/mpeg,audio/mp4,audio/aac,.m4a" : "", assetAccepts(accept,"font") ? ".woff,.woff2,.ttf,.otf" : "", assetAccepts(accept,"video") ? "video/mp4,video/webm" : "", assetAccepts(accept,"image") ? "image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/avif" : ""].filter(Boolean).join(",")}
      onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void run(() => replacement.current(file)); }} />
    {assetAccepts(accept,"font") && <LocalFontPicker disabled={disabled || busy} contextKey={contextKey} onChoose={onReplace}
      onImport={() => { replacement.current = onReplace; input.current?.click(); }} />}
    {error && <small role="alert">{tr(error)}</small>}
    </div>
  </div>;
}
