export const standardWorkspaceStyle=`
html,body,#root{height:100%;margin:0}#root{height:100dvh}
.standard-monitor-slot,.standard-monitor{width:100%;height:100%;min-height:0;position:relative;overflow:hidden}
.standard-monitor{display:grid;place-items:center;background:transparent;touch-action:none}
.standard-clear-area{position:absolute;inset:var(--studio-monitor-top,0) var(--studio-monitor-right,0) var(--studio-monitor-bottom,0) var(--studio-monitor-left,0);pointer-events:none;visibility:hidden}
.standard-monitor[data-hand=true]{cursor:grab}.standard-monitor:fullscreen{background:#050608}
.standard-stage{position:absolute;overflow:hidden;flex:none;background:repeating-conic-gradient(#17181c 0 25%,#111215 0 50%) 0/16px 16px;box-shadow:var(--studio-picture-shadow)}
.standard-scene-layer{position:absolute;left:0;top:0;transform-origin:0 0}
`;
