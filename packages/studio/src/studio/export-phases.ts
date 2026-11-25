// Shared status labels, independent of the export settings and result UI.
export const exportPhases: Record<string, string> = {
  preparing: '正在准备画面与素材', 'awaiting-action': '等待导出准备完成', rendering: '正在渲染',
  paused: '导出已暂停', resuming: '正在恢复导出', finalizing: '正在完成编码', cancelling: '正在取消并清理',
  saving: '正在保存', completed: '导出完成', failed: '导出失败', cancelled: '导出已取消',
};
