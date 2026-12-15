import {assertArchivePath, assertUniqueArchivePaths} from './archive-path.js';
import {validateProjectConfig, type StandardConfig} from './project-config.js';
import type {StandardValues} from '@motionharness/sdk/standard';
import type {AssetKind, AssetReference} from '@motionharness/sdk';

export interface TemplateFile {
  path: string;
  bytes: number;
  mime: string;
  sha256: string;
}

export interface TemplateAsset {
  reference: AssetReference;
  file: string;
  mime: string;
}

export interface TemplateSettings {
  width: number;
  height: number;
  duration: number;
  fps: number;
}

interface TemplateRenderBase {
  format: 'mh-template-runtime';
  version: 1;
  sourceSha256: string;
  toolchainDigest: string;
  buildId: string;
  settings: TemplateSettings;
  entry: 'experience.html';
  frame: 'frame.html';
  cover: 'cover.png';
  styles: string[];
  assets: TemplateAsset[];
}

export type TemplateRenderContext<Schema = unknown, Document = unknown> = TemplateRenderBase & (
  | {projectType: 'standard'; config: StandardConfig; document?: {values: StandardValues; followDefaults?: string[]}}
  | {projectType: 'pro'; schema: Schema; document: Document}
);

export type TemplateRuntime<Schema = unknown, Document = unknown> = TemplateRenderContext<Schema, Document> & {
  files: TemplateFile[];
};

export function runtimeRecord(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${name}`);
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string, limit = 1024): string {
  if (typeof value !== 'string' || !value || value.length > limit || /[\u0000-\u001f]/u.test(value)) throw new Error(`Invalid ${name}`);
  return value;
}

function digest(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error(`Invalid ${name}`);
  return value;
}

function path(value: unknown, name: string): string {
  const result = text(value, name);
  assertArchivePath(result);
  return result;
}

function mime(value: unknown): string {
  const result = text(value, 'file MIME', 128);
  if (!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*(?:;charset=utf-8)?$/i.test(result)) throw new Error('Invalid file MIME');
  return result;
}

function assetKind(value: unknown): AssetKind {
  if (value === 'image' || value === 'video' || value === 'audio' || value === 'font') return value;
  throw new Error('Invalid asset kind');
}

export function readTemplateSettings(value: unknown): TemplateSettings {
  const input = runtimeRecord(value, 'template settings');
  const number = (name: string, max: number, integer = false) => {
    const result = input[name];
    if (typeof result !== 'number' || !Number.isFinite(result) || result <= 0 || result > max || integer && !Number.isSafeInteger(result)) throw new Error(`Invalid template ${name}`);
    return result;
  };
  const result = {width: number('width', 8192, true), height: number('height', 8192, true), duration: number('duration', 3600), fps: number('fps', 240)};
  if (result.width * result.height > 16_777_216) throw new Error('Template dimensions exceed the pixel budget');
  return result;
}

export function readTemplateRenderContext(value: unknown): TemplateRenderContext {
  const input = runtimeRecord(value, 'template runtime');
  if (input.format !== 'mh-template-runtime' || input.version !== 1 || input.entry !== 'experience.html' || input.frame !== 'frame.html' || input.cover !== 'cover.png') throw new Error('Unsupported template runtime');
  if (!Array.isArray(input.styles) || input.styles.length > 256 || !Array.isArray(input.assets) || input.assets.length > 5000) throw new Error('Invalid runtime file mappings');
  const toolchainDigest = text(input.toolchainDigest, 'toolchain digest', 256);
  if (!/^(?:sha256:)?[a-f0-9]{64}$/.test(toolchainDigest)) throw new Error('Toolchain must have an immutable digest');
  const base: TemplateRenderBase = {
    format: 'mh-template-runtime', version: 1,
    sourceSha256: digest(input.sourceSha256, 'source digest'),
    toolchainDigest, buildId: digest(input.buildId, 'build identity'),
    settings: readTemplateSettings(input.settings),
    entry: 'experience.html', frame: 'frame.html', cover: 'cover.png',
    styles: input.styles.map(item => path(item, 'style path')),
    assets: input.assets.map(item => {
      const asset = runtimeRecord(item, 'runtime asset');
      const reference = runtimeRecord(asset.reference, 'asset reference');
      return {reference: {$asset: digest(reference.$asset, 'asset digest'), kind: assetKind(reference.kind), name: text(reference.name, 'asset name', 512)}, file: path(asset.file, 'asset path'), mime: mime(asset.mime)};
    }),
  };
  if (input.projectType === 'standard') {
    if (validateProjectConfig(input.config) !== 'standard') throw new Error('Standard runtime configuration differs');
    const config = input.config as StandardConfig;
    if (['width', 'height', 'fps', 'duration'].some(key => config[key as keyof TemplateSettings] !== base.settings[key as keyof TemplateSettings])) throw new Error('Standard runtime dimensions differ');
    if (input.document === undefined) return {...base, projectType: 'standard', config};
    const document = runtimeRecord(input.document, 'Standard parameter snapshot');
    const values = runtimeRecord(document.values, 'Standard values') as StandardValues;
    if (!config.parameters || Object.keys(values).length !== Object.keys(config.parameters).length ||
        Object.keys(values).some(key => !Object.hasOwn(config.parameters!, key))) throw new Error('Standard parameter snapshot differs from its declaration');
    if (document.followDefaults !== undefined && (!Array.isArray(document.followDefaults) ||
        document.followDefaults.some(key => typeof key !== 'string' || !Object.hasOwn(values, key)))) throw new Error('Invalid Standard default bindings');
    return {...base, projectType: 'standard', config, document: {values, ...(document.followDefaults ? {followDefaults: document.followDefaults} : {})}};
  }
  if (input.projectType === 'pro') {
    const schema = runtimeRecord(input.schema, 'Pro schema');
    const document = runtimeRecord(input.document, 'Pro document');
    return {...base, projectType: 'pro', schema, document};
  }
  throw new Error('Unknown template project type');
}

export function readTemplateRuntime(value: unknown, expected?: {sourceSha256?: string; toolchainDigest?: string}): TemplateRuntime {
  const context = readTemplateRenderContext(value);
  const input = runtimeRecord(value, 'template runtime');
  if (!Array.isArray(input.files) || input.files.length < 3 || input.files.length > 5000) throw new Error('Invalid runtime file inventory');
  let total = 0;
  const files = input.files.map(item => {
    const file = runtimeRecord(item, 'runtime file');
    if (typeof file.bytes !== 'number' || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > 536_870_912) throw new Error('Invalid runtime file size');
    total += file.bytes;
    return {path: path(file.path, 'runtime file path'), bytes: file.bytes, mime: mime(file.mime), sha256: digest(file.sha256, 'runtime file digest')};
  });
  if (files.some(file => file.path === 'manifest.json')) throw new Error('The runtime inventory must not include its own manifest');
  if (total > 536_870_912) throw new Error('Runtime output exceeds its byte budget');
  assertUniqueArchivePaths(files.map(file => ({path: file.path, kind: 'file'})));
  const paths = new Set(files.map(file => file.path));
  for (const required of [context.entry, context.frame, context.cover, ...context.styles, ...context.assets.map(asset => asset.file)]) if (!paths.has(required)) throw new Error(`Runtime file is undeclared: ${required}`);
  if (files.find(file => file.path === context.entry)?.mime !== 'text/html' || files.find(file => file.path === context.frame)?.mime !== 'text/html' || files.find(file => file.path === context.cover)?.mime !== 'image/png') throw new Error('Invalid runtime entry or cover MIME');
  const assetIds = new Set<string>();
  for (const asset of context.assets) {
    const file = files.find(file => file.path === asset.file);
    if (!file || file.sha256 !== asset.reference.$asset || file.mime !== asset.mime || assetIds.has(asset.reference.$asset)) throw new Error('Runtime asset identity differs from its declared file');
    assetIds.add(asset.reference.$asset);
  }
  if (expected?.sourceSha256 !== undefined && context.sourceSha256 !== expected.sourceSha256 || expected?.toolchainDigest !== undefined && context.toolchainDigest !== expected.toolchainDigest) throw new Error('Runtime provenance differs from its frozen task');
  return {...context, files};
}
