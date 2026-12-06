import {Thumbnail} from '@motionharness/ui/swatch';
import { useStudioI18n } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "react";
import { ImageIcon, Film, Type, AudioLines } from "lucide-react";
import type { AssetCatalogItem, AssetInfo } from "./types.js";
export function AssetThumbnail({
  item,
  load,
  locked,
}: {
  item: Pick<AssetCatalogItem, "reference" | "label">;
  load(hash: string, signal: AbortSignal): Promise<AssetInfo>;
  locked: boolean;
}) {
  const {text:tr}=useStudioI18n();
  const element = useRef<HTMLSpanElement>(null),
    [visible, setVisible] = useState(false),
    [info, setInfo] = useState<AssetInfo>(),
    [error, setError] = useState("");
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "100px" },
    );
    if (element.current) observer.observe(element.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || locked) return;
    const controller = new AbortController();
    setError("");
    void load(item.reference.$asset, controller.signal)
      .then((info) => {
        if (!controller.signal.aborted) setInfo(info);
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setError(error instanceof Error ? error.message : String(error));
      });
    return () => controller.abort();
  }, [visible, locked, item.reference.$asset, load]);
  const Icon =
    item.reference.kind === "font"
      ? Type
      : item.reference.kind === "video"
        ? Film
        : item.reference.kind === 'audio' ? AudioLines : ImageIcon;
  return (
    <Thumbnail
      ref={element}
      className="studio-asset-thumbnail"
      title={
        tr(error) ||
        [
          info?.width && `${info.width} × ${info.height}`,
          info?.duration !== undefined && tr("{0} 秒",[info.duration.toFixed(2)]),
          info?.sampleRate&&`${info.sampleRate} Hz`,info?.channels&&`${info.channels} ch`,
        ]
          .filter(Boolean)
          .join(" · ")
      }
    >
      {info?.thumbnail ? (
        <img
          src={`data:image/png;base64,${info.thumbnail}`}
          alt={tr("{0}预览",[item.label])}
        />
      ) : (
        <Icon size={22} />
      )}
      <small>
        {error
          ? tr("预览失败")
          : info?.animated
            ? "GIF"
            : item.reference.kind === "video"
              ? tr("视频")
              : null}
      </small>
    </Thumbnail>
  );
}
