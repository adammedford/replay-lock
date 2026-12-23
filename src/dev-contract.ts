/** Portable contracts for development capture. This module has no Node imports. */
export const DEV_SCHEMA_VERSION = 2 as const;
const EXTERNAL_PREFIX = "external:";
const identifierSource = "[\\p{ID_Start}$_][\\p{ID_Continue}$]*";
const externalName = new RegExp(`^${identifierSource}$`, "u");
// A specifier may itself start with `#` (a subpath import), so the export is
// what follows the last one.
const externalDeclaration = new RegExp(`^[^\\s\\p{Cc}]+#${identifierSource}$`, "u");
const externalOperation = new RegExp(`^${EXTERNAL_PREFIX}([^\\s\\p{Cc}]+#${identifierSource})(?:\\.${identifierSource})*$`, "u");
export function isDevExternalDeclaration(value: unknown): value is string { return typeof value === "string" && value.length <= 256 && externalDeclaration.test(value); }
export function parseDevExternal(declaration: string): { specifier: string; name: string } {
  const split = declaration.lastIndexOf("#");
  return { specifier: declaration.slice(0, split), name: declaration.slice(split + 1) };
}
/** The trace operation of a declared call; members follow the declared export. */
export function devExternalOperation(declaration: string, members: readonly string[]): string | undefined {
  const operation = `${EXTERNAL_PREFIX}${[declaration, ...members].join(".")}`;
  return members.every((member) => externalName.test(member)) && operation.length <= 512 ? operation : undefined;
}
/** The declaration a traced operation belongs to, or undefined for a built-in operation. */
export function devExternalDeclaration(operation: string): string | undefined {
  return operation.length <= 512 ? externalOperation.exec(operation)?.[1] : undefined;
}
export type DevEnvironment = "node" | "browser";
export interface DevLocator {
  module: string;
  kind: "export" | "local" | "nested";
  namePath: string[];
}
export interface DevOptions {
  capture?: { mode?: "automatic" | "annotated"; include?: string[]; exclude?: string[]; retention?: false | Partial<DevRetentionPolicy> };
  effects?: { randomness?: boolean; time?: boolean; fetch?: boolean; filesystem?: boolean; environment?: string[];
    /** Calls recorded as inputs and never run by replay: `<specifier>#<export>`. */
    external?: string[] };
  /** Explicit synthetic values used only while verifying module initialization. */
  replay?: { environment?: Record<string, string> };
}
export interface DevRetentionPolicy { maxPerCallable: number; maxPerGroup: number }
export interface ResolvedDevOptions {
  /** Resolved Vite string aliases, supplied by the host rather than user capture policy. */
  resolveAliases?: { find: string; replacement: string }[];
  /** Package export/import conditions of the host's environments; without them, unknown conditions fail closed. */
  resolveConditions?: Record<DevEnvironment, string[]>;
  capture: { mode: "automatic" | "annotated"; include: string[]; exclude: string[]; retention?: false | DevRetentionPolicy };
  effects: { randomness: boolean; time: boolean; fetch: boolean; filesystem: boolean; environment: string[]; external?: string[] };
  replay?: { environment: Record<string, string> };
}
export type DevValue =
  | { kind: "undefined" | "null" }
  | { kind: "boolean"; value: boolean }
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "array"; items: DevValue[] }
  | { kind: "record"; entries: { key: string; value: DevValue }[] }
  | { kind: "date"; value: string }
  | { kind: "bytes"; type: "ArrayBuffer" | "Uint8Array" | "Buffer"; value: string }
  /** Ordered, and names may repeat. Only text entries are supported. */
  | { kind: "formData"; entries: { name: string; value: string }[] }
  | { kind: "error"; name: string; message: string; fields: { key: string; value: DevValue }[] }
  | { kind: "adapted"; adapterId: string; version: number; payload: DevValue };
export interface DevCompletion { kind: "return" | "throw"; value: DevValue }
export type TraceEvent =
  | { kind: "call"; id: number; operation: string; arguments: DevValue }
  /** `settled` marks a declared external call that returned a promise: replay must hand back a promise too. */
  | { kind: "return" | "throw"; id: number; value: DevValue; settled?: true };
export interface DevMetadata {
  locator: DevLocator;
  sourceGraphDigest: string;
  generation: string;
  environment: DevEnvironment;
}
export interface DevObservation extends DevMetadata {
  arguments: DevValue;
  trace: TraceEvent[];
  completion: DevCompletion;
}
export interface DevBlock {
  code: string;
  locator?: DevLocator;
  metadata?: DevMetadata;
}
export interface DevActivity { kind: "invoked" | "completed"; metadata: DevMetadata }
export interface DevRuntimeProfile {
  environment: DevEnvironment;
  runtime: string;
  timezone: string;
  locale: string;
}
export interface DevCase {
  schemaVersion: 2;
  caseId: string;
  locator: DevLocator;
  environment: DevEnvironment;
  arguments: DevValue;
  trace: TraceEvent[];
  completion: DevCompletion;
  comparison: "exact" | { kind: "tolerance"; leaves: { path: (string | number)[]; epsilon: number }[] };
  eligibility: { verdict: "replayable"; reasonCodes: string[] };
  provenance: {
    sourceGraphDigest: string;
    lockfileDigest: string;
    runtimeProfile: DevRuntimeProfile;
    captureStatus: "complete" | "partial";
  };
}
export interface DevCandidate extends DevCase { occurrences: number; replacesCaseId?: string }
export interface DevAdapter {
  id: string;
  version: number;
  type: { prototype: object };
  serialize(value: object): unknown;
  deserialize(payload: unknown): object;
}
export interface DevCodecOptions {
  adapters?: readonly DevAdapter[];
  isProxy?: (value: unknown) => boolean;
}
export interface DevRuntimeConfiguration extends DevCodecOptions {
  onObservation(observation: DevObservation): void;
  onBlock(block: DevBlock): void;
  onActivity?(activity: DevActivity): void;
}
export interface DevSourcePosition { module: string; line: number; column: number }
export interface DevDiagnostic { code: string; locator?: DevLocator; message: string; position?: DevSourcePosition; causes?: { code: string; position: DevSourcePosition }[] }
/** `plainValues`: the target's built-ins may invoke methods of its values, so adapted instances are refused. */
export type DevTargetRequirement = "plainValues";
export interface DevTarget { locator: DevLocator; replayExport: string; requires?: DevTargetRequirement[] }
export interface DevAnalysis {
  targets: DevTarget[];
  diagnostics: DevDiagnostic[];
  sourceGraphDigest: string;
}
export interface DevTransformOptions {
  root: string;
  id: string;
  code: string;
  environment: DevEnvironment;
  generation: string;
  options: ResolvedDevOptions;
  replay?: boolean;
  runtimeImport?: string;
}
export interface DevTransformResult extends DevAnalysis { code: string; map: unknown }
