/** Use the browser's text history, with an insertion point after undo. */
export function collapseUndoSelection({ currentTarget, nativeEvent }: {
  currentTarget: HTMLTextAreaElement;
  nativeEvent: Event;
}): void {
  if (!('inputType' in nativeEvent) || nativeEvent.inputType !== 'historyUndo') return;
  const { selectionStart, selectionEnd } = currentTarget;
  if (selectionStart !== selectionEnd) currentTarget.setSelectionRange(selectionEnd, selectionEnd);
}
