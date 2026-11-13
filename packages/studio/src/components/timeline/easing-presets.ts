import { NAMED_EASINGS } from '@motionharness/sdk/easing';
export const easingLabels: Record<(typeof NAMED_EASINGS)[number], string> = {
  ease:"CSS 缓动", "quad-in":"二次缓入", "quad-out":"二次缓出",
  linear: "线性", "ease-in": "缓入", "ease-out": "缓出", "ease-in-out": "缓入缓出",
  smooth: "平滑", "sine-in-out": "正弦缓入缓出", "power2-in-out": "二次缓入缓出",
  "power4-out": "四次缓出", "power4-in-out": "四次缓入缓出", "expo-in-out": "指数缓动",
  "step-start": "起点跳变", "step-end": "冻结帧",
};
export const easingOptions=[...NAMED_EASINGS.map(name=>[name,easingLabels[name]] as const),['custom','自定义贝塞尔'] as const];
