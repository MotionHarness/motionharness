export type StandardTableCell = string | number | boolean;
export type StandardTableRow = Readonly<Record<string, StandardTableCell>>;
export type StandardParameterValue = StandardTableCell | readonly StandardTableRow[];
export type StandardValues = Readonly<Record<string, StandardParameterValue>>;

export interface StandardParameterOption {
  readonly label: string;
  readonly value: string;
}

interface StandardParameterBase {
  readonly label?: string;
  readonly group?: string;
}

export interface StandardTextParameter extends StandardParameterBase {
  readonly kind: 'text';
  readonly default: string;
}

export interface StandardNumberParameter extends StandardParameterBase {
  readonly kind: 'number';
  readonly default: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
}

export interface StandardColorParameter extends StandardParameterBase {
  readonly kind: 'color';
  readonly default: string;
}

export interface StandardBooleanParameter extends StandardParameterBase {
  readonly kind: 'boolean';
  readonly default: boolean;
}

export interface StandardSelectParameter extends StandardParameterBase {
  readonly kind: 'select';
  readonly default: string;
  readonly options: readonly StandardParameterOption[];
}

export type StandardScalarParameter =
  | StandardTextParameter
  | StandardNumberParameter
  | StandardColorParameter
  | StandardBooleanParameter
  | StandardSelectParameter;

export interface StandardTableParameter extends StandardParameterBase {
  readonly kind: 'table';
  readonly columns: Readonly<Record<string, StandardScalarParameter & {readonly group?: never}>>;
  readonly identity: string;
  readonly default: readonly StandardTableRow[];
  readonly minItems?: number;
  readonly maxItems?: number;
}

export type StandardParameter = StandardScalarParameter | StandardTableParameter;
export type StandardParameterKind = StandardParameter['kind'];
export type StandardScalarKind = StandardScalarParameter['kind'];

export type Vec3 = readonly [number, number, number];

export interface Viewport3DPose {
  readonly position: Vec3;
  readonly target: Vec3;
  readonly up?: Vec3;
  readonly fov?: number;
  readonly near?: number;
  readonly far?: number;
}

export interface Viewport3DCameraReport {
  readonly position: Vec3;
  readonly target: Vec3;
  readonly up: Vec3;
  readonly fov: number;
  readonly aspect: number;
  readonly near: number;
  readonly far: number;
}

export interface ThreeLikeCamera {
  readonly isCamera?: boolean;
  readonly isPerspectiveCamera?: boolean;
  readonly position: { x: number; y: number; z: number; set(x: number, y: number, z: number): unknown };
  readonly up: { x: number; y: number; z: number; set(x: number, y: number, z: number): unknown };
  readonly quaternion?: { x: number; y: number; z: number; w: number; set(x: number, y: number, z: number, w: number): unknown };
  fov?: number;
  aspect?: number;
  near?: number;
  far?: number;
  lookAt(x: number, y: number, z: number): void;
  updateMatrixWorld?(force?: boolean): void;
  updateProjectionMatrix?(): void;
  getWorldDirection?(target: { x: number; y: number; z: number }): { x: number; y: number; z: number };
}

export interface StandardView3D {
  readCamera?(): Viewport3DCameraReport | null;
  applyView?(pose: Viewport3DPose | null): void;
}

export interface StandardScene<V = StandardValues> {
  prepareFrame(time: number, values: Readonly<V>, view?: Viewport3DPose | null): void | Promise<void>;
  render?(): void | Promise<void>;
  dispose(): void | Promise<void>;
  readonly camera?: ThreeLikeCamera;
  readonly cameraTarget?: Vec3 | (() => Vec3);
  readonly view3d?: boolean | StandardView3D;
}

export interface StandardSceneContext<V = StandardValues> {
  readonly root: HTMLElement;
  readonly width: number;
  readonly height: number;
  readonly pixelRatio: number;
  readonly media: StandardMedia;
  readonly values: Readonly<V>;
}

export type StandardSceneFactory<V = StandardValues> = (
  context: StandardSceneContext<V>,
) => StandardScene<V> | Promise<StandardScene<V>>;

export interface StandardAudioTrack {
  readonly referenceId?: string;
  src: string;
  start?: number;
  duration?: number;
  offset?: number;
  stream?: number;
  volume?: number;
  pan?: number;
  fadeIn?: number;
  fadeOut?: number;
  loop?: boolean;
  muted?: boolean;
}

export interface StandardMedia {
  video(src: string): Promise<{ element: HTMLVideoElement; prepareFrame(time: number): Promise<void> }>;
}
