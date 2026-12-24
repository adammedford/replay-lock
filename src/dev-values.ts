import type { DevAdapter, DevBinding, DevCodecOptions, DevValue } from "./dev-contract.js";

/** Limits apply before any persistence or content-derived identity is possible. */
export const DEV_VALUE_LIMITS = Object.freeze({ depth: 20, nodes: 10_000, bytes: 256 * 1024 });

const codedErrors = new WeakSet<object>();
export function devValueError(code: string): Error & { code: string } {
  const error = Object.assign(new Error(code), { code });
  codedErrors.add(error);
  return error;
}
function fail(code = "UNSUPPORTED_VALUE"): never { throw devValueError(code); }
function coded<T>(invoke: () => T): T {
  try { return invoke(); }
  catch (error) {
    if (error && typeof error === "object" && codedErrors.has(error)) throw error;
    return fail();
  }
}
// These heuristics are kept byte-identical to ./sensitive.ts, which the Node
// runtime scanner (observation-safety.ts) uses. This module cannot import that
// one -- dev-values.js is a realm-portable leaf with no imports -- so a
// cross-check test (sensitive-parity) fails if the two ever diverge.
const secretKeyPattern = /(?:password|passwd|passphrase|secret|apikey|accesstoken|refreshtoken|authorization|cookie|privatekey|credential)/i;
const secretValuePatterns = [
  /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|gh[pousr]_|github_pat_|\bsk-|sk_live_|rk_live_|xox[bpars]-|\b(?:basic|bearer)\s+\S+/i,
  /(?:password|passwd|passphrase|secret|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|authorization|cookie|private[_ -]?key)["']?\s*[:=]\s*["']?[^\s"'&,}]+/i,
  /https?:\/\/[^/\s]+:[^/\s]+@/i,
  /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
];
// Declared database calls can return stored password hashes, which the shared
// patterns above do not describe.
const passwordHashPattern = /\$2[abxy]\$\d\d\$[./A-Za-z0-9]{53}|\$argon2(?:id|i|d)\$|\$scrypt\$/;
function safeKey(key: string): void {
  safeString(key);
  if (secretKeyPattern.test(key.replace(/[^a-z0-9]/gi, "").toLocaleLowerCase("en-US"))) fail("SENSITIVE_VALUE");
}
function safeString(value: string): void {
  if (value.length > DEV_VALUE_LIMITS.bytes) fail("OVERSIZED_OBSERVATION");
  if (passwordHashPattern.test(value) || secretValuePatterns.some((pattern) => pattern.test(value))) fail("SENSITIVE_VALUE");
}

const errorTypes = new Map<object, string>([
  [Error.prototype, "Error"], [TypeError.prototype, "TypeError"], [RangeError.prototype, "RangeError"],
  [SyntaxError.prototype, "SyntaxError"], [ReferenceError.prototype, "ReferenceError"],
  [URIError.prototype, "URIError"], [EvalError.prototype, "EvalError"], [AggregateError.prototype, "AggregateError"],
]);
const errorFactories: Record<string, (message: string) => Error> = {
  Error: m => new Error(m), TypeError: m => new TypeError(m), RangeError: m => new RangeError(m),
  SyntaxError: m => new SyntaxError(m), ReferenceError: m => new ReferenceError(m),
  URIError: m => new URIError(m), EvalError: m => new EvalError(m), AggregateError: m => new AggregateError([], m),
};
// Access Buffer only through the host global; browser bundles contain no Node dependency.
function bufferType(): { prototype: object; from(value: Uint8Array): Uint8Array } | undefined {
  return (globalThis as typeof globalThis & { Buffer?: { prototype: object; from(value: Uint8Array): Uint8Array } }).Buffer;
}
/**
 * The realm's FormData when this module loads. One replaced or patched later is
 * unsupported: reading it would run that code.
 */
const NativeFormData = (globalThis as { FormData?: typeof FormData }).FormData;
const formDataMethods = NativeFormData ? (Reflect.ownKeys(NativeFormData.prototype).map((key) => [key, Object.getOwnPropertyDescriptor(NativeFormData.prototype, key)!.value as unknown] as const)) : [];
const formDataEntries = NativeFormData?.prototype.entries;
function formDataIntact(): boolean {
  return Reflect.ownKeys(NativeFormData!.prototype).length === formDataMethods.length
    && formDataMethods.every(([key, method]) => Object.getOwnPropertyDescriptor(NativeFormData!.prototype, key)?.value === method);
}
/** The realm's Response when this module loads; its accessors are only ever called through these references. */
const NativeResponse = (globalThis as { Response?: typeof Response }).Response;
const responseGetters = new Map((["status", "statusText", "headers", "body", "bodyUsed", "type", "url", "redirected"] as const)
  .map((key) => [key, NativeResponse && Object.getOwnPropertyDescriptor(NativeResponse.prototype, key)?.get] as const));
const cloneResponse = NativeResponse?.prototype.clone;
const headerEntries = (globalThis as { Headers?: typeof Headers }).Headers?.prototype.entries;
/** The realm's Request when this module loads. Only its URL and method are ever read. */
const NativeRequest = (globalThis as { Request?: typeof Request }).Request;
const requestGetters = { url: NativeRequest && Object.getOwnPropertyDescriptor(NativeRequest.prototype, "url")?.get, method: NativeRequest && Object.getOwnPropertyDescriptor(NativeRequest.prototype, "method")?.get };
/** Marks a replayed Request, whose other members are replaced by guards. */
const replayedRequest = Symbol.for("replaylock.dev.request");
const RESPONSE_BODY_MS = 250, RESPONSE_BODY_CHUNKS = 4;
const nullBodyStatuses = new Set([101, 204, 205, 304]);
type DevResponse = Extract<DevValue, { kind: "response" }>;

function safeHeader(name: string, value: string): void {
  safeKey(name); safeString(value);
  if (/(?:^|-)(?:token|session)(?:$|-)/.test(name)) fail("SENSITIVE_VALUE");
  // A redirect carries one-time codes and tokens in its URL.
  if (name === "location" || name === "content-location") safeParameters(value);
}
/** Refuses credentials in a URL's query or fragment, including in a URL nested in a parameter. */
function safeParameters(url: string): void {
  for (const part of url.split(/[?#]/).slice(1)) for (const [key, value] of new URLSearchParams(part)) {
    safeKey(key); safeString(value);
    if (/^(?:code|otp|state|token)$/i.test(key)) fail("SENSITIVE_VALUE");
    safeParameters(value);
  }
}
type DevRequest = Extract<DevValue, { kind: "request" }>;
function sealRequest(url: unknown, method: unknown): DevRequest {
  if (!NativeRequest || typeof url !== "string" || typeof method !== "string") fail();
  safeString(url); safeString(method); safeParameters(url);
  const parsed = new URL(url);
  if (parsed.username || parsed.password) fail("SENSITIVE_VALUE");
  // Replay builds a Request from these two, so they must survive that unchanged.
  const rebuilt = new NativeRequest(url, { method });
  if (!/^https?:$/.test(parsed.protocol) || requestGetters.url!.call(rebuilt) !== url || requestGetters.method!.call(rebuilt) !== method) fail();
  return { kind: "request", url, method };
}
/** The recorded form of a Request, or undefined for any other value. Its headers and body are not read. */
function requestValue(value: object, options: DevCodecOptions): DevRequest | undefined {
  if (!NativeRequest || options.isProxy?.(value) || Object.getPrototypeOf(value) !== NativeRequest.prototype) return undefined;
  if (!requestGetters.url || !requestGetters.method) fail();
  // A string key is something the application attached, which a case would lose.
  const own = Reflect.ownKeys(value);
  if (!own.includes(replayedRequest) && own.some((key) => typeof key === "string")) fail();
  return sealRequest(requestGetters.url.call(value), requestGetters.method.call(value));
}
/** A Request with the recorded URL and method. Reading any other member calls `unrecorded`, which must throw. */
function guardedRequest(node: DevRequest, unrecorded: (member: string) => never): Request {
  const request = new NativeRequest!(node.url, { method: node.method });
  Object.defineProperty(request, replayedRequest, { value: true });
  for (let owner: object | null = NativeRequest!.prototype; owner && owner !== Object.prototype; owner = Object.getPrototypeOf(owner) as object | null) {
    for (const key of Reflect.ownKeys(owner)) {
      if (typeof key !== "string" || ["constructor", "url", "method"].includes(key) || Object.hasOwn(request, key)) continue;
      const touch = (): never => unrecorded(key);
      Object.defineProperty(request, key, { get: touch, set: touch });
    }
  }
  return request;
}
/** A body is text, so the property-name rules apply only once it is parsed. */
function safeBody(text: string, type: string): void {
  safeString(text);
  if (/^application\/x-www-form-urlencoded\b/i.test(type)) for (const [key, value] of new URLSearchParams(text)) { safeKey(key); safeString(value); }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return; }
  const visit = (value: unknown): void => {
    if (typeof value === "string") safeString(value);
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { if (!Array.isArray(value)) safeKey(key); visit(item); }
  };
  visit(parsed);
}
function sealResponse(head: Omit<DevResponse, "body">, body: string | null): DevResponse {
  const type = head.headers.find((header) => header.name === "content-type")?.value ?? "";
  // A FormData body gets a random boundary.
  if (/^multipart\//i.test(type) || (body !== null && nullBodyStatuses.has(head.status))) fail();
  if (body !== null) safeBody(body, type);
  const node: DevResponse = { ...head, body };
  if (new TextEncoder().encode(JSON.stringify(node)).length > DEV_VALUE_LIMITS.bytes) fail("OVERSIZED_OBSERVATION");
  return node;
}
/** Everything about a Response except its body, or undefined for any other value. Refuses one that cannot be recorded faithfully. */
function responseHead(value: unknown, options: DevCodecOptions): Omit<DevResponse, "body"> | undefined {
  if (!NativeResponse || !value || typeof value !== "object" || options.isProxy?.(value) || Object.getPrototypeOf(value) !== NativeResponse.prototype) return undefined;
  if (!headerEntries || !cloneResponse || [...responseGetters.values()].some((getter) => !getter)) fail();
  const internal = Reflect.ownKeys(new NativeResponse());
  if (Reflect.ownKeys(value).some((key) => !internal.includes(key))) fail();
  const get = (key: "status" | "statusText" | "headers" | "body" | "bodyUsed" | "type" | "url" | "redirected"): unknown => responseGetters.get(key)!.call(value);
  // Fetched, opaque and error responses are not values the callable built.
  if (get("type") !== "default" || get("url") !== "" || get("redirected") || get("bodyUsed") || (get("body") as ReadableStream | null)?.locked) fail();
  const status = get("status") as number, statusText = get("statusText") as string;
  safeString(statusText);
  const headers = [...headerEntries.call(get("headers") as Headers)].map(([name, value]) => { safeHeader(name, value); return { name, value }; });
  return { kind: "response", status, statusText, headers };
}
/** Whether a value is a Response; throws for one that may not be recorded. Never reads its body. */
export function checkDevResponse(value: unknown, options: DevCodecOptions = {}): boolean {
  return coded(() => responseHead(value, options) !== undefined);
}
async function readBody(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader(), chunks: Uint8Array[] = [];
  let size = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(devValueError("UNSUPPORTED_VALUE")), RESPONSE_BODY_MS); });
  late.catch(() => {});
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), late]);
      if (done) break;
      if (!(value instanceof Uint8Array)) fail();
      size += value.byteLength; chunks.push(value);
      if (size > DEV_VALUE_LIMITS.bytes || chunks.length > RESPONSE_BODY_CHUNKS) fail("OVERSIZED_OBSERVATION");
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    // Lossy decoding would make different bodies look equal.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error && typeof error === "object" && codedErrors.has(error) ? error : devValueError("UNSUPPORTED_VALUE");
  } finally { clearTimeout(timer); }
}
/**
 * Encodes a completion, which may be a whole Response. Its status and headers
 * are read, and its body cloned, before this returns; only reading the clone is
 * asynchronous.
 */
export function encodeDevCompletion(value: unknown, options: DevCodecOptions = {}): DevValue | Promise<DevValue> {
  return coded(() => {
    const head = responseHead(value, options);
    if (!head) return encode(value, options);
    if (responseGetters.get("body")!.call(value) === null) return sealResponse(head, null);
    // Bodies made from data are byte streams. Reading any other stream would run
    // the application's own source early, or more often than the application does.
    // A byte stream of its own looks the same, so the chunk limit bounds that.
    try { (responseGetters.get("body")!.call(value) as ReadableStream).getReader({ mode: "byob" }).releaseLock(); } catch { fail(); }
    const body = responseGetters.get("body")!.call(cloneResponse!.call(value as Response)) as ReadableStream<Uint8Array>;
    return readBody(body).then((text) => coded(() => sealResponse(head, text)));
  });
}
/** Encodes a declared call's result, which may be a Response without a body. */
export function encodeDevResult(value: unknown, options: DevCodecOptions = {}): DevValue {
  return coded(() => {
    const head = responseHead(value, options);
    if (!head) return encode(value, options);
    // Reading a body is asynchronous, and the caller may consume it first.
    if (responseGetters.get("body")!.call(value) !== null) fail();
    return sealResponse(head, null);
  });
}
function data(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !("value" in descriptor)) fail();
  return descriptor.value;
}
function keys(value: object): string[] {
  const result = Reflect.ownKeys(value);
  if (result.some(key => typeof key !== "string")) fail();
  if (result.length > DEV_VALUE_LIMITS.nodes) fail("OVERSIZED_OBSERVATION");
  return (result as string[]).sort();
}
function dense(value: unknown, mutability: "mutable" | "readonly" = "mutable"): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fail();
  const length = data(value, "length") as number;
  if (mutability === "mutable" && !Object.getOwnPropertyDescriptor(value, "length")!.writable) fail();
  if (length > DEV_VALUE_LIMITS.nodes) fail("OVERSIZED_OBSERVATION");
  if (keys(value).length !== length + 1) fail();
  return Array.from({ length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable ||
        (mutability === "mutable" && (!descriptor.configurable || !descriptor.writable))) fail();
    return descriptor.value;
  });
}
function bytesSafe(bytes: Uint8Array): void {
  if (bytes.byteLength > DEV_VALUE_LIMITS.bytes) fail("OVERSIZED_OBSERVATION");
  safeString(new TextDecoder().decode(bytes));
  safeString(new TextDecoder("utf-16le").decode(bytes));
  safeString(new TextDecoder("utf-16be").decode(bytes));
}
function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function unbase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) fail();
  const result = Uint8Array.from(atob(value), char => char.charCodeAt(0));
  if (base64(result) !== value) fail();
  bytesSafe(result);
  return result;
}
function byteBudget(): (value: string | number) => void {
  let bytes = 0;
  return value => {
    bytes += typeof value === "number" ? value : new TextEncoder().encode(value).length;
    if (bytes > DEV_VALUE_LIMITS.bytes) fail("OVERSIZED_OBSERVATION");
  };
}

export function validateDevAdapters(adapters: readonly DevAdapter[]): readonly DevAdapter[] {
  return coded(() => validateAdapters(adapters));
}
function validateAdapters(adapters: readonly DevAdapter[]): readonly DevAdapter[] {
  const ids = new Set<string>();
  const prototypes = new Set<object>();
  // Configuration registries are often frozen by the public defineReplayLock helper.
  // Their mutability is not part of the captured value model.
  for (const candidate of dense(adapters, "readonly")) {
    if (!candidate || typeof candidate !== "object") fail("VALUE_ADAPTER_DEFINITION_INVALID");
    const id = data(candidate, "id"), version = data(candidate, "version"), type = data(candidate, "type");
    if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(id) ||
        !Number.isSafeInteger(version) || (version as number) < 1 || !type ||
        (typeof type !== "function" && typeof type !== "object") ||
        typeof data(candidate, "serialize") !== "function" || typeof data(candidate, "deserialize") !== "function") fail("VALUE_ADAPTER_DEFINITION_INVALID");
    safeString(id);
    const prototype = data(type, "prototype");
    if (!prototype || typeof prototype !== "object" ||
        [Object.prototype, Array.prototype, Date.prototype, Uint8Array.prototype, ArrayBuffer.prototype, bufferType()?.prototype].includes(prototype) || errorTypes.has(prototype)) fail("VALUE_ADAPTER_DEFINITION_INVALID");
    if (ids.has(id) || prototypes.has(prototype)) fail("VALUE_ADAPTER_DEFINITION_INVALID");
    ids.add(id); prototypes.add(prototype);
  }
  return adapters;
}

/** Arguments reduced to what the parameters bind, holding the bound values by reference. */
export interface DevBoundArguments { readonly values: readonly unknown[]; readonly partial: WeakSet<object>;
  /** Where each Request sits in the arguments, filled in by encoding them. */
  readonly requests: Map<object, DevPath> }
type DevPath = readonly (string | number)[];
/** Arguments a case restored, which hold exactly what it recorded. */
export function restoredDevArguments(values: readonly unknown[]): DevBoundArguments { return { values, partial: new WeakSet(), requests: new Map() }; }
/**
 * Reads the argument rather than the bound locals: a local already holds its
 * default, so recording it would hide an edit to that default.
 */
export function bindDevArguments(args: readonly unknown[], bindings: readonly DevBinding[] | undefined, options: DevCodecOptions = {}): DevBoundArguments {
  const partial = new WeakSet<object>(), requests = new Map<object, DevPath>();
  if (!bindings) return { values: args, partial, requests };
  return coded(() => ({ partial, requests, values: args.map((value, index) => {
    // Frameworks pass arguments to functions that declare none.
    const names = bindings.length ? bindings[index] : [];
    if (!names || !value || typeof value !== "object") return value;
    if (options.isProxy?.(value)) fail();
    // Any other object keeps its ordinary encoding, or its refusal.
    if (Object.getPrototypeOf(value) !== Object.prototype) return value;
    if (Reflect.ownKeys(value).every((key) => typeof key === "string" && names.includes(key))) return value;
    const bound = {};
    for (const name of names) {
      const descriptor = Object.getOwnPropertyDescriptor(value, name);
      // An inherited property is not data the case could restore.
      if (!descriptor && name in Object.prototype) return value;
      if (descriptor && (!("value" in descriptor) || !descriptor.enumerable || !descriptor.configurable || !descriptor.writable)) fail();
      Object.defineProperty(bound, name, { value: descriptor?.value as unknown, writable: true, enumerable: true, configurable: true });
    }
    partial.add(bound);
    return bound;
  }) }));
}
export function encodeDevArguments(bound: DevBoundArguments, options: DevCodecOptions = {}): DevValue {
  return coded(() => {
    bound.requests.clear();
    return encode(bound.values, options, { partial: bound.partial, object: (value, path) => {
      const request = requestValue(value, options);
      if (!request) return undefined;
      // Replay would restore one shared Request as two.
      if (!path || bound.requests.has(value)) fail();
      bound.requests.set(value, path);
      return request;
    } });
  });
}
/**
 * Encodes a declared call's arguments. A Request is recorded only as its place
 * in the caller's own arguments, and `result` names the call behind a withheld one.
 */
export function encodeDevCallArguments(args: readonly unknown[], requests: ReadonlyMap<object, DevPath> | undefined, result: (value: object) => number | undefined, options: DevCodecOptions = {}): DevValue {
  return coded(() => encode(args, options, { object: (value, path) => {
    const call = path?.length === 1 ? result(value) : undefined;
    if (call !== undefined) return { kind: "resultReference", call };
    if (!path || !NativeRequest || options.isProxy?.(value) || Object.getPrototypeOf(value) !== NativeRequest.prototype) return undefined;
    const source = requests?.get(value);
    if (!source) fail();
    return { kind: "argumentReference", path: [...source] };
  } }));
}
/** The first thing the current parameters read that the recording left out. */
export function unrecordedDevArgument(value: DevValue, bindings: readonly DevBinding[] | undefined): string | undefined {
  if (value.kind !== "array" || bindings?.length === 0) return undefined;
  for (const [index, item] of value.items.entries()) {
    if (item.kind !== "bound") continue;
    const names = bindings?.[index];
    if (!names) return `all of arguments[${index}]`;
    const missing = names.find((name) => !item.entries.some((entry) => entry.key === name));
    if (missing !== undefined) return `arguments[${index}].${missing}`;
  }
  return undefined;
}
export function encodeDevValue(value: unknown, options: DevCodecOptions = {}): DevValue {
  return coded(() => encode(value, options));
}
interface DevEncoding {
  partial?: WeakSet<object>;
  /** Encodes an object itself, or declines. The path is absent where one could not be followed back. */
  object?(value: object, path: DevPath | undefined): DevValue | undefined;
}
function encode(value: unknown, options: DevCodecOptions, encoding: DevEncoding = {}): DevValue {
  const adapters = validateDevAdapters(options.adapters ?? []);
  let nodes = 0;
  const charge = byteBudget();
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number, allowAdapter = true, path?: DevPath): DevValue => {
    if (++nodes > DEV_VALUE_LIMITS.nodes || depth > DEV_VALUE_LIMITS.depth) fail("OVERSIZED_OBSERVATION");
    charge(8);
    if (options.isProxy?.(value)) fail();
    if (value === undefined) return { kind: "undefined" };
    if (value === null) return { kind: "null" };
    if (typeof value === "boolean") return { kind: "boolean", value };
    if (typeof value === "number") {
      if (!Number.isFinite(value) || Object.is(value, -0)) fail();
      return { kind: "number", value };
    }
    if (typeof value === "string") { safeString(value); charge(JSON.stringify(value)); return { kind: "string", value }; }
    if (typeof value !== "object") fail();
    const own = encoding.object?.(value, path);
    if (own) { charge(JSON.stringify(own)); return own; }
    if (seen.has(value)) fail();
    seen.add(value);
    const prototype: object | null = Object.getPrototypeOf(value);
    const adapter = allowAdapter ? adapters.find(a => a.type.prototype === prototype) : undefined;
    if (adapter) {
      charge(adapter.id);
      let payload: unknown;
      try { payload = adapter.serialize(value); } catch { fail("VALUE_ADAPTER_SERIALIZE_FAILED"); }
      return { kind: "adapted", adapterId: adapter.id, version: adapter.version, payload: visit(payload, depth + 1, false) };
    }
    if (Array.isArray(value)) return { kind: "array", items: dense(value).map((v, index) => visit(v, depth + 1, allowAdapter, path && [...path, index])) };
    if (prototype === Date.prototype) {
      if (keys(value).length) fail();
      const time = Date.prototype.getTime.call(value);
      if (!Number.isFinite(time)) fail();
      return { kind: "date", value: Date.prototype.toISOString.call(value) };
    }
    if (prototype === ArrayBuffer.prototype || prototype === Uint8Array.prototype || prototype === bufferType()?.prototype) {
      const type = prototype === ArrayBuffer.prototype ? "ArrayBuffer" : prototype === Uint8Array.prototype ? "Uint8Array" : "Buffer";
      const native = type === "ArrayBuffer" ? ArrayBuffer.prototype : Object.getPrototypeOf(Uint8Array.prototype) as object;
      const get = (key: string): unknown => Object.getOwnPropertyDescriptor(native, key)!.get!.call(value);
      const length = get("byteLength") as number;
      if (length > DEV_VALUE_LIMITS.bytes) fail("OVERSIZED_OBSERVATION");
      // Byte indices are payload bytes, not individual canonical nodes.
      const ownKeys = Reflect.ownKeys(value);
      if (ownKeys.length !== (type === "ArrayBuffer" ? 0 : length) || ownKeys.some((key, index) => key !== String(index))) fail();
      const buffer = type === "ArrayBuffer" ? value as ArrayBuffer : get("buffer") as ArrayBuffer;
      // A shared/resizable backing store cannot provide an atomic value snapshot.
      if (Object.getPrototypeOf(buffer) !== ArrayBuffer.prototype || Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "resizable")?.get?.call(buffer)) fail();
      const bytes = new Uint8Array(buffer, type === "ArrayBuffer" ? 0 : get("byteOffset") as number, length);
      bytesSafe(bytes);
      const encoded = base64(bytes); charge(encoded);
      return { kind: "bytes", type, value: encoded };
    }
    if (NativeFormData && prototype === NativeFormData.prototype) {
      // Node may keep its internal state under symbols; a string key is an application override.
      if (!formDataIntact() || Reflect.ownKeys(value).some((key) => typeof key === "string")) fail();
      const entries: { name: string; value: string }[] = [];
      for (const [name, item] of formDataEntries!.call(value as FormData)) {
        if (++nodes > DEV_VALUE_LIMITS.nodes) fail("OVERSIZED_OBSERVATION");
        // A File's contents can only be read asynchronously.
        if (typeof item !== "string") fail();
        safeKey(name); safeString(item);
        charge(JSON.stringify(name)); charge(JSON.stringify(item));
        entries.push({ name, value: item });
      }
      return { kind: "formData", entries };
    }
    const errorName = prototype && errorTypes.get(prototype);
    if (errorName) {
      const message = Object.hasOwn(value, "message") ? data(value, "message") : "";
      if (typeof message !== "string") fail();
      safeString(message);
      charge(JSON.stringify(message));
      const fields = [];
      for (const key of keys(value)) {
        if (key === "stack" || key === "message") continue;
        if (key === "name") fail();
        safeKey(key);
        charge(JSON.stringify(key));
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
        if (!("value" in descriptor) || !descriptor.configurable || !descriptor.writable || descriptor.enumerable !== (key !== "cause" && key !== "errors")) fail();
        fields.push({ key, value: visit(descriptor.value, depth + 1, allowAdapter) });
      }
      return { kind: "error", name: errorName, message, fields };
    }
    if (prototype !== Object.prototype) fail();
    return { kind: encoding.partial?.has(value) ? "bound" : "record", entries: keys(value).map(key => {
      safeKey(key);
      charge(JSON.stringify(key));
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!("value" in descriptor) || !descriptor.enumerable || !descriptor.configurable || !descriptor.writable) fail();
      return { key, value: visit(descriptor.value, depth + 1, allowAdapter, path && [...path, key]) };
    }) };
  };
  const result = visit(value, 0, true, encoding.object && []);
  if (new TextEncoder().encode(JSON.stringify(result)).length > DEV_VALUE_LIMITS.bytes) fail("OVERSIZED_OBSERVATION");
  return result;
}

/** Validation never calls an adapter or a property getter. It returns a detached node. */
export function validateDevValue(value: unknown): DevValue {
  return coded(() => validate(value));
}
/** A callable's recorded arguments, whose items may be reduced to what the parameters bind, and which may hold requests. */
export function validateDevArguments(value: unknown): DevValue {
  return coded(() => validate(value, "arguments"));
}
/** A traced call's arguments. Only a declared call may refer to requests and withheld results. */
export function validateDevCallArguments(value: unknown, external: boolean): DevValue {
  return coded(() => validate(value, external ? "call" : "value"));
}
/** What a traced call returned or threw. Only a declared call may settle with a Response, or withhold what it returned. */
export function validateDevSettlement(value: unknown, external: boolean, withholdable: boolean): DevValue {
  return coded(() => {
    const kind = external && value && typeof value === "object" ? data(value, "kind") : undefined;
    if (kind === "withheld") {
      if (!withholdable || Object.getPrototypeOf(value) !== Object.prototype || keys(value as object).join() !== "kind") fail();
      return { kind };
    }
    const result = kind === "response" ? validateDevCompletion(value) : validate(value);
    if (result.kind === "response" && result.body !== null) fail();
    return result;
  });
}
/** Whether a reference's path leads to a request in these arguments. */
export function resolvesDevRequest(args: DevValue, path: DevPath): boolean {
  let node: DevValue | undefined = args;
  for (const step of path) {
    if (node?.kind === "array" && typeof step === "number") node = node.items[step];
    else if ((node?.kind === "record" || node?.kind === "bound") && typeof step === "string") node = node.entries.find((entry) => entry.key === step)?.value;
    else return false;
  }
  return node?.kind === "request";
}
/** A completion, which may be a whole Response. */
export function validateDevCompletion(value: unknown): DevValue {
  return coded(() => {
    if (!value || typeof value !== "object" || data(value, "kind") !== "response") return validate(value);
    const shape = (input: unknown, expected: string): object => {
      if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype || keys(input).join() !== expected) fail();
      return input;
    };
    shape(value, "body,headers,kind,status,statusText");
    const status = data(value, "status"), statusText = data(value, "statusText"), body = data(value, "body");
    if (!Number.isInteger(status) || (status as number) < 200 || (status as number) > 599 || typeof statusText !== "string" || (body !== null && typeof body !== "string")) fail();
    safeString(statusText);
    let previous = "";
    const headers = dense(data(value, "headers")).map((entry) => {
      shape(entry, "name,value");
      const name = data(entry as object, "name"), text = data(entry as object, "value");
      // Headers sorts names and joins repeats, so each appears once.
      if (typeof name !== "string" || typeof text !== "string" || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name) || name <= previous) fail();
      previous = name;
      safeHeader(name, text);
      return { name, value: text };
    });
    return sealResponse({ kind: "response", status: status as number, statusText, headers }, body);
  });
}
function validate(value: unknown, role: "value" | "arguments" | "call" = "value"): DevValue {
  let nodes = 0;
  const charge = byteBudget();
  const seen = new WeakSet<object>();
  const object = (value: unknown, expected: string[]): Record<string, unknown> => {
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype || seen.has(value)) fail();
    seen.add(value);
    if (JSON.stringify(keys(value)) !== JSON.stringify(expected.sort())) fail();
    const copy: Record<string, unknown> = {};
    for (const key of expected) Object.defineProperty(copy, key, { value: data(value, key), enumerable: true });
    return copy;
  };
  const string = (value: unknown): string => { if (typeof value !== "string") fail(); safeString(value); charge(JSON.stringify(value)); return value; };
  // `plain` is false inside errors and adapters, where a request has no path.
  const visit = (input: unknown, depth: number, allowAdapter = true, plain = true): DevValue => {
    if (++nodes > DEV_VALUE_LIMITS.nodes || depth > DEV_VALUE_LIMITS.depth) fail("OVERSIZED_OBSERVATION");
    charge(8);
    if (!input || typeof input !== "object") fail();
    const kind = data(input, "kind");
    const fields = (input: unknown, plainFields = plain): { key: string; value: DevValue }[] => {
      let previous: string | undefined;
      return dense(input).map(entry => {
        const node = object(entry, ["key", "value"]);
        const key = string(node.key); safeKey(key);
        if (previous !== undefined && previous >= key) fail();
        previous = key;
        return { key, value: visit(node.value, depth + 1, allowAdapter, plainFields) };
      });
    };
    switch (kind) {
      case "null": case "undefined": object(input, ["kind"]); return { kind };
      case "boolean": {
        const node = object(input, ["kind", "value"]); if (typeof node.value !== "boolean") fail(); return { kind, value: node.value };
      }
      case "number": {
        const node = object(input, ["kind", "value"]);
        if (typeof node.value !== "number" || !Number.isFinite(node.value) || Object.is(node.value, -0)) fail();
        return { kind, value: node.value };
      }
      case "string": return { kind, value: string(object(input, ["kind", "value"]).value) };
      case "date": {
        const value = string(object(input, ["kind", "value"]).value), date = new Date(value);
        if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) fail(); return { kind, value };
      }
      case "bytes": {
        const node = object(input, ["kind", "type", "value"]), value = string(node.value);
        if (node.type !== "ArrayBuffer" && node.type !== "Uint8Array" && node.type !== "Buffer") fail();
        unbase64(value); return { kind, type: node.type, value };
      }
      case "array": return { kind, items: dense(object(input, ["kind", "items"]).items).map(v => visit(v, depth + 1, allowAdapter, plain)) };
      case "request": {
        if (role !== "arguments" || !plain || depth === 0) fail();
        const node = object(input, ["kind", "url", "method"]);
        return sealRequest(string(node.url), string(node.method));
      }
      case "argumentReference": {
        if (role !== "call" || !plain || depth === 0) fail();
        const path = dense(object(input, ["kind", "path"]).path);
        if (!path.length || path.length > DEV_VALUE_LIMITS.depth || typeof path[0] !== "number") fail();
        return { kind, path: path.map((step) => {
          if (typeof step === "string") { safeKey(step); charge(JSON.stringify(step)); return step; }
          if (!Number.isSafeInteger(step) || (step as number) < 0) fail();
          return step as number;
        }) };
      }
      case "resultReference": {
        const { call } = object(input, ["kind", "call"]);
        if (role !== "call" || depth !== 1 || !Number.isSafeInteger(call) || (call as number) < 0) fail();
        return { kind, call: call as number };
      }
      case "bound": if (role !== "arguments" || depth !== 1) fail(); return { kind, entries: fields(object(input, ["kind", "entries"]).entries) };
      case "record": return { kind, entries: fields(object(input, ["kind", "entries"]).entries) };
      case "formData": return { kind, entries: dense(object(input, ["kind", "entries"]).entries).map((entry) => {
        if (++nodes > DEV_VALUE_LIMITS.nodes) fail("OVERSIZED_OBSERVATION");
        const node = object(entry, ["name", "value"]), name = string(node.name);
        safeKey(name);
        return { name, value: string(node.value) };
      }) };
      case "error": {
        const node = object(input, ["kind", "name", "message", "fields"]), name = string(node.name);
        if (!Object.hasOwn(errorFactories, name)) fail();
        const entries = fields(node.fields, false);
        if (entries.some(e => ["name", "stack", "message"].includes(e.key))) fail();
        return { kind, name, message: string(node.message), fields: entries };
      }
      case "adapted": {
        if (!allowAdapter) fail();
        const node = object(input, ["kind", "adapterId", "version", "payload"]), adapterId = string(node.adapterId);
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(adapterId) || !Number.isSafeInteger(node.version) || (node.version as number) < 1) fail();
        return { kind, adapterId, version: node.version as number, payload: visit(node.payload, depth + 1, false, false) };
      }
      default: return fail();
    }
  };
  const result = visit(value, 0);
  if (new TextEncoder().encode(JSON.stringify(result)).length > DEV_VALUE_LIMITS.bytes) fail("OVERSIZED_OBSERVATION");
  return result;
}

/** Adapter construction is confined to explicit replay/preflight decoding. */
export function decodeDevValue(value: unknown, options: DevCodecOptions = {}): unknown {
  return coded(() => decode(validateDevArguments(value), options));
}
/** Restores a callable's arguments. Reading anything a case does not record of a Request calls `unrecorded`, which must throw. */
export function decodeDevArguments(value: unknown, unrecorded: (member: string) => never, options: DevCodecOptions = {}): unknown[] {
  return coded(() => { const args = decode(validateDevArguments(value), options, unrecorded); if (!Array.isArray(args)) fail(); return args; });
}
/** Restores a validated trace value. References and withheld results have none; replay supplies what they stand for. */
export function decodeDevTraceValue(value: DevValue, options: DevCodecOptions = {}): unknown {
  return coded(() => decode(value, options));
}
function decode(root: DevValue, options: DevCodecOptions, unrecorded?: (member: string) => never): unknown {
  const adapters = validateDevAdapters(options.adapters ?? []);
  const visit = (node: DevValue): unknown => {
    switch (node.kind) {
      case "undefined": return undefined;
      case "argumentReference": case "resultReference": case "withheld": return undefined;
      case "request": if (!unrecorded) fail(); return guardedRequest(node, unrecorded);
      case "response":
        if (node.body !== null) fail();
        if (!NativeResponse) fail("RUNTIME_PROFILE_MISMATCH");
        return new NativeResponse(null, { status: node.status, statusText: node.statusText, headers: node.headers.map(({ name, value }): [string, string] => [name, value]) });
      case "null": return null;
      case "number": case "boolean": case "string": return node.value;
      case "date": return new Date(node.value);
      case "bytes": {
        const bytes = unbase64(node.value);
        if (node.type === "ArrayBuffer") return bytes.buffer;
        if (node.type === "Uint8Array") return bytes;
        const Buffer = bufferType(); if (!Buffer) fail("RUNTIME_PROFILE_MISMATCH"); return Buffer.from(bytes);
      }
      case "array": return node.items.map(visit);
      case "record": case "bound": return Object.fromEntries(node.entries.map(e => [e.key, visit(e.value)]));
      case "formData": {
        if (!NativeFormData) fail("RUNTIME_PROFILE_MISMATCH");
        if (!formDataIntact()) fail();
        const form = new NativeFormData();
        for (const entry of node.entries) form.append(entry.name, entry.value);
        return form;
      }
      case "error": {
        const error = errorFactories[node.name]!(node.message);
        for (const field of node.fields) Object.defineProperty(error, field.key, { value: visit(field.value), writable: true, configurable: true, enumerable: field.key !== "cause" && field.key !== "errors" });
        return error;
      }
      case "adapted": {
        const adapter = adapters.find(a => a.id === node.adapterId && a.version === node.version);
        if (!adapter) fail("VALUE_ADAPTER_MISSING");
        let result: object;
        try { result = adapter.deserialize(visit(node.payload)); } catch { fail("VALUE_ADAPTER_DESERIALIZE_FAILED"); }
        if (!result || typeof result !== "object" || options.isProxy?.(result) || Object.getPrototypeOf(result) !== adapter.type.prototype) fail("VALUE_ADAPTER_PROTOTYPE_MISMATCH");
        if (JSON.stringify(encodeDevValue(result, options)) !== JSON.stringify(node)) fail("VALUE_ADAPTER_ROUND_TRIP_MISMATCH");
        return result;
      }
    }
  };
  return visit(root);
}

export function assertDevSafe(value: unknown): void { encodeDevValue(value); }
