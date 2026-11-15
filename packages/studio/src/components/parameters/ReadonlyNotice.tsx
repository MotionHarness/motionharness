import {Notice,NoticeDescription} from '@motionharness/ui/notice';
import {MonitorNotice} from '../canvas/MonitorNotice.js';
import { useStudioI18n } from "../../lib/i18n.js";
import { useState } from "react";
import { LockKeyhole, Copy } from "lucide-react";
import { Button } from "@motionharness/ui/button";
export function ReadonlyNotice({
  reason,
  prompt,
  onDismiss,
  monitor = false,
}: {
  reason: string;
  prompt?: string;
  onDismiss?(): void;
  monitor?: boolean;
}) {
  const {text:tr}=useStudioI18n();
  const localizedPrompt = prompt ? tr(prompt) : "";
  const [message, setMessage] = useState("");
  const Container=monitor?MonitorNotice:Notice;
  return (
    <Container tone="warning" icon={<LockKeyhole size={16}/>} onDismiss={onDismiss} dismissTelemetryId="components.parameters.readonly-notice.button.001" dismissLabel={tr("关闭编辑提示")}>
      <p>
        {tr(reason)}
      </p>
      {prompt && (
        <>
          <NoticeDescription>{tr("建议 prompt：{0}",[localizedPrompt])}</NoticeDescription>
          <Button data-telemetry-id="components.parameters.readonly-notice.button.002"
            type="button"
            size="xs"
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(localizedPrompt);
                setMessage("已复制");
              } catch {
                setMessage("复制失败，请选择上方文字复制");
              }
            }}
          >
            <Copy size={12} />
            {tr("复制建议")}
          </Button>
        </>
      )}
      {message&&<NoticeDescription role="status">{tr(message)}</NoticeDescription>}
    </Container>
  );
}
