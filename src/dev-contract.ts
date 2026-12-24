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
/** Traced built-in methods whose result depends on the locale and time zone. The `Date` receiver is the first argument. */
export const DEV_LOCALE_METHODS: ReadonlySet<string> = new Set(["toLocaleDateString", "toLocaleTimeString", "toLocaleString"]);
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
  /** Vite `define` keys for `process` or its properties, which exist in the browser only through them. */
  processDefines?: string[];
  capture: { mode: "automatic" | "annotated"; include: string[]; exclude: string[]; retention?: false | DevRetentionPolicy };
  effects: { randomness: boolean; time: boolean; fetch: boolean; filesystem: boolean; environment: string[]; external?: string[] };
  replay?: { environment: Record<string, string> };
  /** Installed exports the project vouches for: they run during replay and are not analyzed. Omitted when there are none. */
  trustedPackages?: readonly DevTrustedExport[];
}
export interface DevTrustedExport { readonly package: string; readonly export: string; readonly versions?: string; readonly unpinned: boolean }
export type DevValue =
  | { kind: "undefined" | "null" }
  | { kind: "boolean"; value: boolean }
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "array"; items: DevValue[] }
  | { kind: "record"; entries: { key: string; value: DevValue }[] }
  /**
   * An argument reduced to the properties its parameter binds, because it had
   * others. Only valid as a direct item of a call's recorded arguments.
   */
  | { kind: "bound"; entries: { key: string; value: DevValue }[] }
  | { kind: "date"; value: string }
  | { kind: "bytes"; type: "ArrayBuffer" | "Uint8Array" | "Buffer"; value: string }
  /** Ordered, and names may repeat. Only text entries are supported. */
  | { kind: "formData"; entries: { name: string; value: string }[] }
  /**
   * A whole `Response`. Only valid as a completion or, without a body, as a
   * declared call's result; its status is not a tolerance leaf.
   */
  | { kind: "response"; status: number; statusText: string; headers: { name: string; value: string }[]; body: string | null }
  /**
   * A `Request` in the callable's own arguments. Its headers and body are never
   * recorded, so a case cannot hold a session cookie.
   */
  | { kind: "request"; url: string; method: string }
  /** In a declared call's arguments: the `Request` at this path of the callable's own arguments. */
  | { kind: "argumentReference"; path: (string | number)[] }
  /** In a declared call's arguments: what the declared call with this trace id returned. */
  | { kind: "resultReference"; call: number }
  /** The result of a declared call written directly as another's argument. The callable never sees it. */
  | { kind: "withheld" }
  | { kind: "error"; name: string; message: string; fields: { key: string; value: DevValue }[] }
  | { kind: "adapted"; adapterId: string; version: number; payload: DevValue };
export interface DevCompletion { kind: "return" | "throw"; value: DevValue }
export type TraceEvent =
  | { kind: "call"; id: number; operation: string; arguments: DevValue }
  /**
   * `settled` marks a declared external call that returned a promise: replay
   * must hand back a promise too. `"lazy"` is a thenable that is not a native
   * promise; its work starts only when the caller's `await` calls `then`.
   */
  | { kind: "return" | "throw"; id: number; value: DevValue; settled?: DevSettled };
export type DevSettled = true | "lazy";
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
export type DevBinding = readonly string[] | null;
export interface DevTarget { locator: DevLocator; replayExport: string; requires?: DevTargetRequirement[];
  /** The property names each parameter's pattern binds, or null where a parameter takes its whole argument. */
  bindings?: readonly DevBinding[] }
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
