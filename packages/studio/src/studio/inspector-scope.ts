/** GLOBAL always edits the root, even while an object or keyframe is selected. */
export function inspectorInstanceIds(
  rootInstanceId: string,
  selection: { instances: readonly string[]; keys: readonly unknown[] },
  scope: "selection" | "root",
): readonly string[] {
  if (scope === "root") return [rootInstanceId];
  if (selection.keys.length) return [...new Set(selection.keys.flatMap(key=>key && typeof key === "object" && "instanceId" in key && typeof key.instanceId === "string" && key.instanceId!==rootInstanceId ? [key.instanceId] : []))];
  if (selection.instances.length > 1) return [];
  return selection.instances.filter(id=>id!==rootInstanceId);
}
