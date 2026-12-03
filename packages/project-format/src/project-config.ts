/** Project type is explicit; only the known legacy React configuration implies Pro. */
export type ProjectType = "standard" | "pro";
export interface StandardConfig {
  version: 3;
  projectType: "standard";
  runtimeVersion: 1;
  entry: string;
  width: number;
  height: number;
  duration: number;
  fps: number;
}
/** Written by `mh hub import`: which published template version the project came
 * from. It travels with the project (git and .vmg) so Studio Home can offer newer
 * versions of that template; nothing at runtime depends on it. */
export interface TemplateOrigin {
  templateId: string;
  versionId: string;
  link: string;
  sha256?: string;
}
export function validateTemplateOrigin(value: unknown): asserts value is TemplateOrigin {
  const origin = value as Record<string, unknown> | null;
  if (!origin || typeof origin !== "object" || Array.isArray(origin)
    || Object.keys(origin).some(key => !["templateId", "versionId", "link", "sha256"].includes(key))
    || ["templateId", "versionId", "link"].some(key => typeof origin[key] !== "string" || !(origin[key] as string))
    || origin.sha256 !== undefined && (typeof origin.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(origin.sha256))) throw new Error("template must record templateId, versionId and link");
}
export function projectType(config: unknown): ProjectType {
  if (!config || typeof config !== "object") throw new Error("Invalid mh.json");
  const value = config as Record<string, unknown>;
  if (value.version === 2 && (value.projectType === undefined || value.projectType === "pro")) {
    if (value.runtimeVersion !== undefined && value.runtimeVersion !== 1) throw new Error("Unsupported runtimeVersion");
    return "pro";
  }
  if (value.version !== 3) throw new Error("Unsupported mh.json version");
  if (value.projectType !== "standard" && value.projectType !== "pro") throw new Error("Unsupported projectType");
  if (value.runtimeVersion !== 1) throw new Error("Unsupported runtimeVersion");
  return value.projectType;
}
export function validateProjectConfig(config: unknown): ProjectType {
  const type = projectType(config), value = config as Record<string, unknown>;
  if (value.template !== undefined) validateTemplateOrigin(value.template);
  if (typeof value.entry !== "string" || !value.entry || value.entry.includes("\\") || value.entry.includes("\0") || value.entry.includes(":") || value.entry.replace(/^(\.\/)+/, "").split("/").some(part => !part || part === "." || part === "..") || /^[a-z]:/i.test(value.entry)) throw new Error("entry must be a project-relative file path");
  if (type === "standard") {
    for (const key of ["width", "height", "duration", "fps"]) {
      const number = value[key];
      if (typeof number !== "number" || !Number.isFinite(number) || number <= 0 || (["width", "height"].includes(key) && !Number.isSafeInteger(number))) throw new Error(`Invalid Standard ${key}`);
    }
    if (value.audio !== undefined) {
      if (!Array.isArray(value.audio)) throw new Error('audio must be an array');
      for (const track of value.audio) {
        if (!track || typeof track.src !== 'string' || !track.src || /[\\\0:]/.test(track.src) || track.src.replace(/^(\.\/)+/, '').split('/').some((part:string)=>!part||part==='.'||part==='..')) throw new Error('audio src must be a project-relative file path');
        for (const key of ['start','offset','duration','fadeIn','fadeOut','stream','volume','pan']) if (track[key] !== undefined && (typeof track[key] !== 'number' || !Number.isFinite(track[key]) || !['volume','pan'].includes(key) && track[key]<0 || key==='stream'&&!Number.isSafeInteger(track[key]) || key==='pan'&&Math.abs(track[key])>1)) throw new Error(`Invalid audio ${key}`);
        for (const key of ['muted','loop']) if (track[key] !== undefined && typeof track[key] !== 'boolean') throw new Error(`Audio ${key} must be a boolean`);
      }
    }
  }
  return type;
}
