import { useStudioI18n } from "../../lib/i18n.js";
import { Tabs, TabsList, TabsTrigger } from "@motionharness/ui/tabs";
import { useContext, useEffect, useRef, useState } from "react";
import { Upload, LocateFixed, Replace, Trash2, Tags, Star } from "lucide-react";
import type { AssetReference } from "@motionharness/sdk";
import type { AssetCatalogItem, AssetInfo } from "./types.js";
import {
  assetAccept,
  assetBytes,
  assetKindLabel,
} from "./types.js";
import { AssetThumbnail } from "./AssetThumbnail.js";
import { AssetCenterNavigation } from "./AssetCenterNavigation.js";
import { ReadonlyNotice } from "../parameters/ReadonlyNotice.js";
import { TextEditor } from "../parameters/TextEditor.js";
import { Button } from "@motionharness/ui/button";
import { Input } from "@motionharness/ui/input";
import { FieldGroup } from "@motionharness/ui/field";
import { CornerFrame } from "@motionharness/ui/decoration";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@motionharness/ui/select";
import { Popover, PopoverTrigger, PopoverContent } from "@motionharness/ui/popover";
function AudioAudition({reference,active,locked,contextKey,activate,load}:{reference:AssetReference;active:boolean;locked:boolean;contextKey:string;activate():void;load(reference:AssetReference):Promise<AudioBuffer>}){
 const {text}=useStudioI18n(),context=useRef<AudioContext|undefined>(undefined),source=useRef<AudioBufferSourceNode|undefined>(undefined),generation=useRef(0),[status,setStatus]=useState<'idle'|'loading'|'playing'>('idle'),[error,setError]=useState('');
 const stop=()=>{generation.current++;if(source.current){source.current.onended=null;try{source.current.stop();}catch{}source.current.disconnect();source.current=undefined;}setStatus('idle');};
 const close=()=>{stop();const old=context.current;context.current=undefined;if(old&&old.state!=='closed')void old.close().catch(()=>{});};
 useEffect(()=>{if(!active||locked)close();},[active,locked]);
 useEffect(()=>close,[contextKey,reference.$asset]);
 const play=async()=>{
  if(status!=='idle'){stop();return;}activate();setError('');setStatus('loading');const token=++generation.current;
  try{
   const audio=context.current??=new AudioContext();await audio.resume();const buffer=await load(reference);if(token!==generation.current)return;
   if(audio.state!=='running')throw new Error(text('音频设备暂不可用，请重新试听。'));
   const node=audio.createBufferSource();node.buffer=buffer;node.connect(audio.destination);source.current=node;node.onended=()=>{if(source.current===node){source.current=undefined;node.disconnect();setStatus('idle');}};
   node.start();setStatus('playing');
  }catch(cause){if(token===generation.current){stop();setError(String(cause));}}
 };
 return <><Button data-telemetry-id="assets.audio.audition" size="xs" variant="outline" disabled={locked} onClick={()=>void play()}>{text(status==='idle'?'试听原件':status==='loading'?'取消试听':'停止试听')}</Button>{error&&<small role="alert">{text(error)}</small>}</>;
}
export function AssetCenter({
  revision,
  buildId,
  locked,
  read,
  command,
  preview,
  selectInstance,
  deviceCommand,
  devicePreview,
  addSound,
  audition,
  playbackRunning=false,
  pausePlayback,
}: {
  audition?(reference:AssetReference):Promise<AudioBuffer>;
  playbackRunning?:boolean;
  pausePlayback?():void;
  addSound?(item:AssetCatalogItem):Promise<void>;
  deviceCommand(route: string, body: Record<string, unknown>): Promise<unknown>;
  devicePreview(hash: string, signal: AbortSignal): Promise<AssetInfo>;
  revision: number;
  buildId: string;
  locked: boolean;
  read<T>(path: string): Promise<T>;
  command(route: string, body: Record<string, unknown>): Promise<unknown>;
  preview(hash: string, signal: AbortSignal): Promise<AssetInfo>;
  selectInstance(id: string): void;
}) {
  const {text:tr}=useStudioI18n();
  const reveal=useContext(AssetCenterNavigation)?.target;
  const [auditionHash,setAuditionHash]=useState<string>();
  const [projectItems, setProjectItems] = useState<AssetCatalogItem[]>([]),
    [deviceItems, setDeviceItems] = useState<AssetCatalogItem[]>([]),
    [source, setSource] = useState("project"),
    [search, setSearch] = useState(reveal?.name??""),
    [kind, setKind] = useState("all"),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [refresh, setRefresh] = useState(0),
    [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null),
    replacement = useRef<HTMLInputElement>(null),
    target = useRef<
      { item: AssetCatalogItem; revision: number; buildId: string } | undefined
    >(undefined);
  useEffect(() => {
    if (!reveal) return;
    setSource("project");
    setKind("all");
    setSearch(reveal.name??"");
  }, [reveal]);
  useEffect(() => {
    let current = true;
    setLoading(true);
    void Promise.all([
      read<{ items: AssetCatalogItem[] }>("assets/catalog"),
      read<{ items: AssetCatalogItem[] }>("assets/device"),
    ])
      .then(([project, device]) => {
        if (current) {
          if (!project || !device || !Array.isArray(project.items) || !Array.isArray(device.items)) {
            throw new Error("素材列表响应无效，请重试或重新打开工程。");
          }
          setProjectItems(project.items);
          setDeviceItems(device.items);
          setError("");
        }
      })
      .catch((error) => {
        if (current)
          setError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [revision, buildId, refresh, read]);
  const projectHashes = new Set(
      projectItems.map((item) => item.reference.$asset),
    ),
    deviceHashes = new Set(deviceItems.map((item) => item.reference.$asset));
  const items = (source === "project" ? projectItems : deviceItems).filter(
    (item) =>
      (kind === "all" || item.reference.kind === kind) &&
      [item.label, item.reference.name, ...item.tags].some((value) =>
        value.toLowerCase().includes(search.toLowerCase()),
      ),
  );
  const metadata = async (
    item: AssetCatalogItem,
    change: { label?: string; tags?: string[] },
  ) => {
    if (source === "device")
      await deviceCommand("assets/device/update", {
        assetId: item.reference.$asset,
        ...change,
      });
    else
      await command("library", {
        operation: "put",
        reference: item.reference,
        label: item.label,
        tags: item.tags,
        ...change,
      });
    setRefresh((value) => value + 1);
  };
  const favorite = async (item: AssetCatalogItem, remove: boolean) => {
    if (locked || busy) return;
    setBusy(true);
    setError("");
    try {
      await deviceCommand(
        remove ? "assets/device/remove" : "assets/device/favorite",
        { assetId: item.reference.$asset },
      );
      setMessage(
        remove ? "已取消收藏，工程引用保持不变。" : "已收藏到设备素材库。",
      );
      setRefresh((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  const mutate = async (route: string, body: Record<string, unknown>) => {
    if (locked || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await command(route, body);
      setRefresh((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  const importFiles = async (files: File[]) => {
    if (locked || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    let count = 0;
    try {
      for (const file of files) {
        await command("assets/import", {
          name: file.name,
          file,
        });
        count++;
      }
      setMessage(`已导入 ${count} 个素材`);
    } catch (cause) {
      setError(
        `${count ? `已导入 ${count} 个；` : ""}${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      setRefresh((value) => value + 1);
      setBusy(false);
    }
  };
  const replaceFile = async (file: File) => {
    const selected = target.current;
    if (!selected || locked || busy) return;
    const { item } = selected;
    setBusy(true);
    setError("");
    try {
      await command("assets/library-replace", {
        assetId: item.reference.$asset,
        name: file.name,
        file,
        expectedRevision: selected.revision,
        expectedBuildId: selected.buildId,
      });
      setMessage(
        `已替换 ${item.editableReferences} 处参数引用；源码与默认值引用保持不变。`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRefresh((value) => value + 1);
      setBusy(false);
    }
  };
  return (
    <FieldGroup asChild variant="inset"><section
      className="studio-asset-center"
      aria-label={tr("素材中心")}
      data-dragging={dragging || undefined}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node))
          setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        void importFiles(Array.from(event.dataTransfer.files));
      }}
    >
      <CornerFrame asChild tone="neutral"><Button data-telemetry-id="components.assets.asset-center.button.001"
        className="studio-asset-import"
        variant="outline"
        disabled={locked || busy}
        onClick={() => input.current?.click()}
      >
        <Upload size={18} />
        <span>
          {tr("导入素材")}<small>{tr("图片、SVG、视频、声音或字体")}</small>
        </span>
      </Button></CornerFrame>
      <input data-telemetry-id="components.assets.asset-center.input.001"
        ref={input}
        type="file"
        multiple
        hidden
        accept={assetAccept}
        aria-label={tr("导入素材文件")}
        onChange={(event) => {
          void importFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <input data-telemetry-id="components.assets.asset-center.input.002"
        ref={replacement}
        type="file"
        hidden
        accept={assetAccept}
        aria-label={tr("替换素材文件")}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void replaceFile(file);
          event.target.value = "";
        }}
      />
      <p className="studio-field-description">
        {tr("可拖入文件；导入后可在组件参数中选用。")}
      </p>
      <div className="studio-asset-filters">
        <Input data-telemetry-id="assets.search"
          type="search"
          aria-label={tr("搜索素材")}
          placeholder={tr("搜索名称或标签")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger data-telemetry-id="components.assets.asset-center.selecttrigger.002" aria-label={tr("素材类型")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem data-telemetry-id="components.assets.asset-center.selectitem.003" value="all">{tr("全部类型")}</SelectItem>
            <SelectItem data-telemetry-id="components.assets.asset-center.selectitem.004" value="image">{tr("图片")}</SelectItem>
            <SelectItem data-telemetry-id="components.assets.asset-center.selectitem.005" value="video">{tr("视频")}</SelectItem>
            <SelectItem data-telemetry-id="components.assets.asset-center.kind-audio" value="audio">{tr("音频")}</SelectItem>
            <SelectItem data-telemetry-id="components.assets.asset-center.selectitem.006" value="font">{tr("字体")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Tabs value={source} onValueChange={setSource}>
        <TabsList aria-label={tr("素材来源")}>
          <TabsTrigger value="project">
            {tr("当前工程")} {projectItems.length}
          </TabsTrigger>
          <TabsTrigger value="device">
            {tr("设备素材库")} {deviceItems.length}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="studio-asset-section-title">
        {tr(source === "project" ? "当前工程素材" : "设备收藏素材")}
        <span>{tr("{0} 个素材",[items.length])}</span>
      </div>
      {error && (
        <p role="alert" className="studio-field-error">
          {tr(error)}
        </p>
      )}
      {message && (
        <p role="status" className="studio-field-description">
          {tr(message)}
        </p>
      )}
      {busy && <p role="status">{tr("正在处理素材…")}</p>}
      <div className="studio-asset-list">
        {items.map((item) => (
          <article
            key={item.reference.$asset}
            data-testid={`asset-${item.reference.$asset}`}
          >
            <AssetThumbnail
              item={item}
              load={source === "device" ? devicePreview : preview}
              locked={locked}
            />
            <div className="studio-asset-copy">
              <TextEditor
                label={tr("{0}名称",[item.label])}
                value={item.label}
                contextKey={`${item.reference.$asset}:${item.label}`}
                disabled={locked || busy}
                onCommit={(label) => metadata(item, { label })}
              />
              <small>
                {tr(assetKindLabel[item.reference.kind])} · {assetBytes(item.bytes)}{" "}
                {source === "project"
                  ? tr(" · {0} 处使用",[item.editableReferences])
                  : ""}
              </small>
              <small>{item.tags.join(" · ") || tr("可用")}</small>
              {item.sourceReferences > 0 && <small>{tr("含源码或默认值引用")}</small>}
            </div>
            <div className="studio-asset-actions">
              {source==='project'&&item.reference.kind==='audio'&&audition&&<AudioAudition reference={item.reference} active={auditionHash===item.reference.$asset&&!playbackRunning} locked={locked} contextKey={`${revision}:${buildId}`} activate={()=>{pausePlayback?.();setAuditionHash(item.reference.$asset);}} load={audition}/>}
              {source==='project'&&(item.reference.kind==='audio'||item.reference.kind==='video')&&addSound&&<Button data-telemetry-id="components.assets.asset-center.add-sound" size="xs" variant="outline" disabled={locked||busy} onClick={()=>{setBusy(true);setError('');void addSound(item).catch(error=>setError(String(error))).finally(()=>setBusy(false));}}>{tr(item.reference.kind==='video'?'添加视频声音':'添加声音')}</Button>}

              <Button data-telemetry-id="components.assets.asset-center.button.007"
                variant="ghost"
                size="icon-xs"
                aria-label={tr(deviceHashes.has(item.reference.$asset)?"取消收藏{0}":"收藏{0}",[item.label])}
                disabled={locked || busy}
                onClick={() =>
                  void favorite(item, deviceHashes.has(item.reference.$asset))
                }
              >
                <Star
                  fill={
                    deviceHashes.has(item.reference.$asset)
                      ? "currentColor"
                      : "none"
                  }
                />
              </Button>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button data-telemetry-id="components.assets.asset-center.button.008"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={tr("编辑{0}标签",[item.label])}
                      >
                        <Tags />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent>
                      <TextEditor
                        label={tr("素材标签（逗号分隔）")}
                        value={item.tags.join(", ")}
                        contextKey={`${item.reference.$asset}:${item.tags.join(",")}`}
                        disabled={locked || busy}
                        onCommit={(value) =>
                          metadata(item, {
                            tags: [
                              ...new Set(
                                value
                                  .split(/[,，]/)
                                  .map((tag) => tag.trim())
                                  .filter(Boolean),
                              ),
                            ],
                          })
                        }
                      />
                    </PopoverContent>
                  </Popover>
              {source === "device" && (
                <Button data-telemetry-id="components.assets.asset-center.button.009"
                  variant="outline"
                  size="xs"
                  disabled={
                    locked || busy || projectHashes.has(item.reference.$asset)
                  }
                  onClick={() =>
                    void mutate("assets/device/use", {
                      assetId: item.reference.$asset,
                    })
                  }
                >
                  {projectHashes.has(item.reference.$asset)
                    ? tr("已加入")
                    : tr("加入工程")}
                </Button>
              )}
              {source === "project" && (
                <>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button data-telemetry-id="components.assets.asset-center.button.010"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={tr("定位{0}使用位置",[item.label])}
                      >
                        <LocateFixed />
                      </Button>
                    </PopoverTrigger>
                    <CornerFrame asChild tone="neutral" surface><PopoverContent className="studio-asset-usage">
                      <strong>{tr("使用位置")}</strong>
                      {item.references.map((usage, index) => (
                        <div key={index}>
                          {usage.instanceId ? (
                            <Button data-telemetry-id="components.assets.asset-center.button.011"
                              variant="ghost"
                              size="sm"
                              onClick={() => selectInstance(usage.instanceId!)}
                            >
                              {usage.kind==='marker'?tr('AI 标记'):usage.parameter}
                              {usage.name ? ` · ${usage.name}` : ""}
                            </Button>
                          ) : (
                            <p className="studio-field-description">
                              {usage.kind === "source"
                                ? tr("源码导入")
                                : usage.kind === "font"
                                  ? tr("字体声明")
                                  : tr("组件默认值")}
                              {tr("（由 Agent 修改）")}
                            </p>
                          )}
                        </div>
                      ))}
                      {!item.references.length && (
                        <p>{tr("未使用，可安全移出素材目录。")}</p>
                      )}
                      {item.sourceReferences > 0 && (
                        <ReadonlyNotice
                          reason="源码和默认值引用需由 Agent 修改。"
                          prompt={`更新“${item.label}”的源码素材引用。`}
                        />
                      )}
                    </PopoverContent></CornerFrame>
                  </Popover>
                  <Button data-telemetry-id="components.assets.asset-center.button.012"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={tr("替换{0}",[item.label])}
                    disabled={locked || busy || !item.editableReferences}
                    title={tr("替换 {0} 处可编辑引用；不改源码和默认值",[item.editableReferences])}
                    onClick={() => {
                      target.current = { item, revision, buildId };
                      replacement.current?.click();
                    }}
                  >
                    <Replace />
                  </Button>
                  <Button data-telemetry-id="components.assets.asset-center.button.013"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={tr("删除{0}",[item.label])}
                    disabled={
                      locked ||
                      busy ||
                      !item.pinned ||
                      item.references.length > 0
                    }
                    title={
                      item.references.length
                        ? tr("仍被引用，不能删除")
                        : tr("移出目录；历史所需原件仍会保留")
                    }
                    onClick={() =>
                      void mutate("library", {
                        operation: "remove",
                        assetId: item.reference.$asset,
                      })
                    }
                  >
                    <Trash2 />
                  </Button>
                </>
              )}
            </div>
          </article>
        ))}
      </div>
      {loading && <p role="status">{tr("正在读取素材…")}</p>}
      {!loading && !items.length && (
        <p className="studio-asset-empty">{tr("没有匹配的素材")}</p>
      )}
    </section></FieldGroup>
  );
}
