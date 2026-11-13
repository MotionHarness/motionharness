import { t, localize } from "@motionharness/core/i18n";
/** Preserve the native failure; conditions are observations, not an inferred cause. */
export function captureFailure(error: unknown, conditions: { focused: boolean; visibility: string }) {
  let originalName = 'UnknownError', message = 'Unknown capture failure';
  try { if (typeof (error as Error)?.name === 'string') originalName = (error as Error).name; } catch {}
  try { if (typeof (error as Error)?.message === 'string') message = (error as Error).message; } catch {}
  const denied = originalName === 'NotAllowedError';
  return Object.assign(new Error(t("无法建立浏览器画面捕获：{0}: {1}", [originalName, localize(message)]), { cause: error }), {
    code: denied ? 'capture_permission_denied' : 'capture_failed',
    details: { stage: 'display-capture', originalName, conditions: { ...conditions }, nextAction: denied ? 'Allow current-tab capture when retrying.' : !conditions.focused || conditions.visibility !== 'visible' ? 'Bring the editor tab to the foreground and retry current-tab capture.' : 'Retry current-tab capture; the underlying cause is unknown. Inspect this task failure before retrying.' },
  });
}
