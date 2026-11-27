import { zipSync, type Zippable } from "fflate";
import { projectType, validateProjectConfig, type ProjectType } from "./project-config.js";
import { archiveCheck, assertUniqueArchivePaths, archivePathKey } from "./archive-path.js";
import { readZipArchive, resolveArchiveLimits, type ArchiveLimits } from "./zip-archive.js";
import { verifyArchiveFileIndex, type ArchiveFileDeclaration } from "./file-index.js";
import {readStandardAudioLayout,type StandardAudioLayout} from './standard-audio-layout.js';
import {readAudioLayout,type AudioLayout} from './audio-layout.js';

export type CompositionPackageManifest = (
  | { format: "mh-project"; version: 2; projectType: ProjectType }
  | { format: "mh-react-project" | "vmg-react-project"; version: 1; projectType?: "pro" }
) & {
  workState: "previewable" | "unverified";
  files: ArchiveFileDeclaration[];
  /** Optional Studio display metadata. `audioLayout` is current for both
   * project types; `standardAudioLayout` is read from older Standard packages. */
  editor?: {audioLayout?:AudioLayout;standardAudioLayout?:StandardAudioLayout};
  /** Optional handoff notes. File integrity remains independently verified. */
  delivery?: {
    createdWithMh?: string;
    runtimeVersion: number;
    dependencies: { required: boolean | null; diagnostic?: string; lockfile?: string; sha256?: string; preparation?: string };
    reopen: string[];
    render: string;
    workStateNote: string;
  };
};
export interface CompositionPackageFile { path: string; bytes: Uint8Array }
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const forbidden = new Set([".git", ".mh", ".tmp", "node_modules"].map(archivePathKey));
function allowed(path: string): boolean {
  if (path.startsWith("work/")) return !path.slice(5).split("/").some(part => forbidden.has(archivePathKey(part)));
  return /^originals\/[a-f0-9]{64}$/.test(path);
}
function checkPayload(paths: string[]) {
  assertUniqueArchivePaths([{ path: "manifest.json", kind: "file" }, ...paths.map(path => ({ path, kind: "file" as const }))]);
  archiveCheck(paths.every(allowed), "invalid_project_payload", "Only current work and original assets belong in a project package");
  // Packages exported before the rename carry the config as work/vmg.json.
  if (!paths.includes("work/mh.json") && !paths.includes("work/vmg.json")) {
    archiveCheck(false, "missing_project_file", "Project package is missing work/mh.json");
  }
}
function checkProject(files: ReadonlyMap<string, Uint8Array>, manifest?: CompositionPackageManifest): ProjectType {
  const bytes = files.get("work/mh.json") ?? files.get("work/vmg.json");
  archiveCheck(bytes, "missing_project_file", "Project package is missing work/mh.json");
  const config = JSON.parse(decoder.decode(bytes));
  const type = projectType(config);
  if (manifest?.version === 1) archiveCheck(type === "pro" && config.version === 2 && (manifest.projectType === undefined || manifest.projectType === "pro"), "project_type_conflict", "Legacy packages may only contain Pro projects");
  if (manifest?.version === 2) archiveCheck(manifest.projectType === type && config.projectType === type, "project_type_conflict", "manifest projectType and mh.json projectType differ");
  // Source can be unfinished. The config still needs an identity; only a runnable
  // package promises a valid entry and metadata.
  if (manifest?.workState === "previewable") {
    validateProjectConfig(config);
    archiveCheck(files.has(`work/${config.entry.replace(/^(\.\/)+/, "")}`), "missing_project_file", "Project entry is missing");
  }
  const encoded = files.get("work/package.json");
  const dependencies = encoded ? JSON.parse(decoder.decode(encoded)) : {};
  if (type === "pro" || ["dependencies", "devDependencies", "optionalDependencies"].some(key => Object.keys(dependencies[key] ?? {}).length > 0)) {
    for (const path of ["work/package.json", "work/pnpm-lock.yaml"]) archiveCheck(files.has(path), "missing_project_file", `Project package is missing ${path}`);
  }
  return type;
}
async function digest(bytes: Uint8Array) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
/** Keep only valid display metadata. A current layout supersedes the legacy
 * Standard row vector, which applies only to the exact audio it was saved for. */
function editorMetadata(editor:CompositionPackageManifest['editor'],type:ProjectType,config:{audio?:unknown}):CompositionPackageManifest['editor'] {
  const audioLayout=readAudioLayout(editor?.audioLayout);
  if(audioLayout)return {audioLayout};
  const standardAudioLayout=type==='standard'?readStandardAudioLayout(editor?.standardAudioLayout,Array.isArray(config.audio)?config.audio.length:0):undefined;
  return standardAudioLayout?{standardAudioLayout}:undefined;
}
/** This format stores source materials only; no compile/discovery is needed. */
export async function createCompositionPackage(input: readonly CompositionPackageFile[], workState: CompositionPackageManifest["workState"], options: Partial<ArchiveLimits> & {editor?:CompositionPackageManifest['editor']} = {}) {
  const {editor,...archiveOptions}=options;
  const limits = resolveArchiveLimits(archiveOptions);
  archiveCheck(workState === "previewable" || workState === "unverified", "invalid_work_state", "Unknown current work state");
  checkPayload(input.map(file => file.path));
  archiveCheck(input.length + 1 <= limits.maxEntries, "entry_count_limit", "Too many project files");
  let inputSize = 0;
  for (const file of input) {
    archiveCheck(file.bytes instanceof Uint8Array, "invalid_input", "Project files must contain bytes");
    inputSize += file.bytes.length;
    archiveCheck(file.bytes.length <= limits.maxEntryBytes && inputSize <= limits.maxExpandedBytes, "expanded_size_limit", "Project files exceed archive limits");
  }
  const files = input.map(file => ({ path: file.path, bytes: new Uint8Array(file.bytes) }));
  const type = checkProject(new Map(files.map(file => [file.path, file.bytes])));
  // Upgrade only the stored identity; source and current unfinished work remain intact.
  const configFile = files.find(file => file.path === "work/mh.json" || file.path === "work/vmg.json")!;
  const config = JSON.parse(decoder.decode(configFile.bytes));
  if (config.projectType === undefined) { config.projectType = type; configFile.bytes = encoder.encode(JSON.stringify(config, null, 2) + "\n"); }
  let total = 0;
  const declarations: ArchiveFileDeclaration[] = [];
  const payload: Zippable = Object.create(null);
  for (const file of files) {
    total += file.bytes.length;
    archiveCheck(file.bytes.length <= limits.maxEntryBytes && total <= limits.maxExpandedBytes, "expanded_size_limit", "Project files exceed archive limits");
    const sha256 = await digest(file.bytes);
    archiveCheck(!file.path.startsWith("originals/") || file.path === `originals/${sha256}`, "original_integrity", "Original asset identity differs from its content");
    declarations.push({ path: file.path, size: file.bytes.length, sha256 });
    // Deflate authored text and keep already encoded or unknown media as-is.
    const text = file.path.startsWith("work/") && /\.(?:[cm]?[jt]sx?|css|html|json|ya?ml|svg|md|txt)$/i.test(file.path);
    payload[file.path] = [file.bytes, { level: text && file.bytes.length >= 256 ? 6 : 0 }];
  }
  const manifest: CompositionPackageManifest = { format: "mh-project", version: 2, projectType: type, workState, files: declarations };
  const metadata=editorMetadata(editor,type,config);
  if(metadata)manifest.editor=metadata;
  payload["manifest.json"] = [encoder.encode(JSON.stringify(manifest)), { level: 6 }];
  const bytes = zipSync(payload, { level: 0, mtime: new Date("2000-01-01T00:00:00Z") });
  await inspectCompositionPackage(bytes, archiveOptions);
  return { manifest, bytes };
}
export async function inspectCompositionPackage(bytes: Uint8Array, options: Partial<ArchiveLimits> = {}) {
  const archive = readZipArchive(bytes, options);
  archiveCheck(archive.index.entries.every(entry => entry.kind === "file"), "invalid_project_payload", "Project packages contain indexed files only");
  const encoded = archive.files.get("manifest.json");
  archiveCheck(encoded && encoded.length <= 4 * 1024 * 1024, "missing_manifest", "Missing or oversized project manifest");
  const manifest = JSON.parse(decoder.decode(encoded)) as CompositionPackageManifest;
  // Read side stays compatible with packages exported before the rename.
  archiveCheck(manifest && ((["mh-react-project", "vmg-react-project"].includes(manifest.format) && manifest.version === 1) || (manifest.format === "mh-project" && manifest.version === 2 && ["standard", "pro"].includes(manifest.projectType!))) && ["previewable", "unverified"].includes(manifest.workState), "invalid_project_manifest", "Unsupported project manifest");
  await verifyArchiveFileIndex(archive.files, manifest.files);
  checkPayload(manifest.files.map(file => file.path));
  checkProject(archive.files, manifest);
  const projectConfig=JSON.parse(decoder.decode(archive.files.get('work/mh.json')??archive.files.get('work/vmg.json')));
  const metadata=editorMetadata(manifest.editor,manifest.projectType??'pro',projectConfig);
  if(metadata)manifest.editor=metadata;else delete manifest.editor;
  for (const file of manifest.files) archiveCheck(!file.path.startsWith("originals/") || file.path === `originals/${file.sha256}`, "original_integrity", "Original asset identity differs from its content");
  return { manifest, files: archive.files };
}
