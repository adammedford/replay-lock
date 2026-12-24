import type {
  DevBinding, DevCodecOptions, DevCompletion, DevEnvironment, DevMetadata, DevObservation,
  DevRuntimeConfiguration, DevRuntimeProfile, DevSettled, DevValue, TraceEvent,
} from "./dev-contract.js";
import { DEV_LOCALE_METHODS, devExternalDeclaration } from "./dev-contract.js";
import { bindDevArguments, checkDevResponse, decodeDevArguments, decodeDevTraceValue, type DevBoundArguments, DEV_VALUE_LIMITS, devValueError, encodeDevArguments, encodeDevCallArguments, encodeDevCompletion, encodeDevResult, encodeDevValue, restoredDevArguments, validateDevAdapters, validateDevCallArguments, validateDevSettlement } from "./dev-values.js";
import { intrinsicsIntact, intrinsicsIntactThisTurn } from "./dev-intrinsics.js";

declare const frameBrand: unique symbol;
/** A lexical capability: withDevContext lends it only for a synchronous handoff. */
export interface RuntimeFrame { readonly [frameBrand]: true }
interface ResponseHandle { id: number; used: boolean }
interface Capture {
  mode: "capture";
  frame: RuntimeFrame;
  parent: Capture | undefined;
  configuration: DevRuntimeConfiguration;
  metadata: DevMetadata;
  arguments: DevValue | undefined;
  bound: DevBoundArguments | undefined;
  /** Objects trusted calls returned, which the package may share between calls, and their recorded form. */
  trusted: { value: object; sealed: string }[];
  plainValues: boolean;
  trace: TraceEvent[];
  bytes: number;
  nextId: number;
  pending: number;
  children: number;
  closed: boolean;
  completed: boolean;
  blocked: boolean;
  responses: WeakMap<object, ResponseHandle>;
}
interface Replay {
  mode: "replay";
  bound: DevBoundArguments;
  frame: RuntimeFrame;
  trace: TraceEvent[];
  cursor: number;
  options: DevCodecOptions;
  mismatch: Error | undefined;
  closed: boolean;
  pending: Map<number, { operation: string; resolve(value: unknown): void; reject(error: unknown): void }>;
  responses: WeakMap<object, ResponseHandle>;
  values: Map<number, unknown>;
}
interface State {
  configuration: DevRuntimeConfiguration | undefined;
  accepting: boolean;
  current: RuntimeFrame | undefined;
  suspended: number;
  frames: WeakMap<RuntimeFrame, Capture | Replay>;
  pending: Set<Capture>;
  waiters: Set<() => void>;
  /** The first declared external touched outside an intercepted call; application code may have caught the throw. */
  externalTouch?: string | undefined;
  /** The first member of a replayed Request read without a recording; application code may have caught the throw. */
  requestRead?: string | undefined;
}
const realmKey = Symbol.for("replaylock.dev.runtime.v2");
const realm = globalThis as typeof globalThis & { [realmKey]?: State };
const state: State = realm[realmKey] ??= {
  configuration: undefined, accepting: false, current: undefined, suspended: 0,
  frames: new WeakMap(), pending: new Set(), waiters: new Set(),
};
const asyncOperations = new Set(["fetch", "Response.json", "Response.text", "Response.arrayBuffer", "fs.readFile"]);
const operations = new Set([
  "Math.random", "crypto.randomUUID", "Date.now", "Date", "new Date", "performance.now",
  ...asyncOperations, "fs.readFileSync", "process.env", "import.meta.env", ...DEV_LOCALE_METHODS,
]);
const supported = (operation: string): boolean => operations.has(operation) || devExternalDeclaration(operation) !== undefined;
const MAX_EVENTS = 10_000;
const MAX_PENDING = 1_000;
const MAX_OBSERVATION_BYTES = DEV_VALUE_LIMITS.bytes;
const json = (value: unknown): string => JSON.stringify(value);

/** Sealed, codec-validated evidence; the verifier renders it without reading application objects. */
export interface DevTraceDifference {
  index: number;
  reason: "operation" | "arguments" | "missing" | "additional" | "unrenderable" | "sequence";
  expected?: TraceEvent;
  actual?: { operation: string; arguments?: DevValue };
}

function outsideCapture<T>(invoke: () => T): T {
  state.suspended++;
  try { return invoke(); } finally { state.suspended--; }
}
function codeOf(error: unknown): string {
  try {
    const code = error && typeof error === "object" ? Object.getOwnPropertyDescriptor(error, "code")?.value : undefined;
    return typeof code === "string" && /^(?:UNSUPPORTED_VALUE|UNSUPPORTED_EFFECT|SENSITIVE_VALUE|OVERSIZED_OBSERVATION|MUTATED_INPUT|VALUE_ADAPTER_[A-Z_]+)$/.test(code) ? code : "UNSUPPORTED_VALUE";
  } catch { return "UNSUPPORTED_VALUE"; }
}
function copyMetadata(metadata: DevMetadata): DevMetadata {
  return { ...metadata, locator: { ...metadata.locator, namePath: [...metadata.locator.namePath] } };
}
function activity(configuration: DevRuntimeConfiguration, kind: "invoked" | "completed", metadata: DevMetadata): void {
  try { outsideCapture(() => configuration.onActivity?.({ kind, metadata: copyMetadata(metadata) })); } catch { /* Observers cannot change application completion. */ }
}
function report(configuration: DevRuntimeConfiguration, code: string, metadata?: DevMetadata): void {
  try { outsideCapture(() => {
    const copy = metadata && copyMetadata(metadata);
    configuration.onBlock(copy ? { code, locator: copy.locator, metadata: copy } : { code });
  }); } catch { /* Observer failures cannot escape into application code. */ }
}
function block(frame: Capture, code: string, ancestors = true): void {
  for (let current: Capture | undefined = frame; current; current = ancestors ? current.parent : undefined) {
    // A Response body can still be read after the callers have completed.
    if (current.blocked || (current !== frame && current.closed)) continue;
    current.blocked = true;
    current.arguments = undefined;
    current.bound = undefined;
    current.trusted = [];
    current.trace = [];
    report(current.configuration, code, current.metadata);
  }
}
function guarded(frame: Capture, invoke: () => void): void {
  if (frame.blocked) return;
  try { outsideCapture(invoke); } catch (error) { block(frame, codeOf(error)); }
}
function nativePromise(value: unknown, options: DevCodecOptions): value is Promise<unknown> {
  // Promise.then consults a receiver's constructor/species; reject overrides first.
  return !!value && typeof value === "object" && !options.isProxy?.(value) && Object.getPrototypeOf(value) === Promise.prototype && Reflect.ownKeys(value).every(key => typeof key === "symbol");
}
function trackPromise(value: Promise<unknown>, onReturn: (value: unknown) => void, onThrow: (error: unknown) => void): void {
  // Do not replace the application's promise or read an arbitrary then getter.
  const observer = Promise.prototype.then.call(value, onReturn, onThrow) as Promise<unknown>;
  void Promise.prototype.then.call(observer, undefined, () => {});
}

/**
 * The `then` a join would call, read as the join reads it. An accessor, or a
 * decorated or subclassed promise, may behave differently when wrapped.
 */
function thenMethod(value: unknown, options: DevCodecOptions): unknown {
  if (!value || (typeof value !== "object" && typeof value !== "function")) return undefined;
  for (let owner: object | null = value; owner; owner = Object.getPrototypeOf(owner) as object | null) {
    if (options.isProxy?.(owner)) return (value as { then?: unknown }).then;
    if (owner === Promise.prototype) throw devValueError("UNSUPPORTED_VALUE");
    const own = Object.getOwnPropertyDescriptor(owner, "then");
    if (!own) continue;
    if (!("value" in own)) throw devValueError("UNSUPPORTED_VALUE");
    return own.value;
  }
  return undefined;
}
/**
 * Stands in for a thenable that starts its work when `then` is called, such as a
 * database query. It forwards the join's one call and starts nothing itself.
 */
function lazyThenable(source: unknown, then: Function, onReturn: (value: unknown) => void, onThrow: (error: unknown) => void): object {
  let recorded = false;
  const once = (record: (value: unknown) => void, value: unknown): void => { if (!recorded) { recorded = true; record(value); } };
  return Object.freeze({ __proto__: null, then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown): unknown => withDevContext(undefined, () => {
    try {
      return Reflect.apply(then, source, [
        (value: unknown) => { once(onReturn, value); return resolve(value); },
        (error: unknown) => { once(onThrow, error); return reject(error); },
      ]);
    } catch (error) { once(onThrow, error); throw error; }
  }) });
}

export function configureDevRuntime(configuration: DevRuntimeConfiguration | undefined): void {
  if (configuration) {
    validateDevAdapters(configuration.adapters ?? []);
    if (typeof configuration.onObservation !== "function" || typeof configuration.onBlock !== "function" || (configuration.onActivity !== undefined && typeof configuration.onActivity !== "function")) throw devValueError("INVALID_CONFIGURATION");
  } else {
    for (const frame of [...state.pending]) { block(frame, "INCOMPLETE_OBSERVATION"); close(frame); }
  }
  state.configuration = configuration;
  state.accepting = configuration !== undefined;
}

export function withDevContext<T>(frame: RuntimeFrame | undefined, invoke: () => T): T {
  const previous = state.current;
  state.current = frame;
  try { return invoke(); } finally { state.current = previous; }
}

/** Runs a rewritten call once its receiver and arguments have been evaluated, in that order. */
export function devInvoke<B, A, T>(binding: B, args: A, call: (binding: B, args: A) => T): T { return call(binding, args); }

/** Capture requirements analysis attaches to a target. */
export interface DevCallPolicy { plainValues?: boolean; bindings?: readonly DevBinding[] }
/**
 * What a declared call written directly as another declared call's argument
 * returned. Only that call receives the value, so a case names the call instead.
 */
class HeldResult {
  value: unknown;
  /** The call's trace id in each frame that recorded it. */
  readonly calls = new Map<Capture | Replay, number>();
}
function adapted(value: DevValue | undefined): boolean {
  if (!value || typeof value !== "object") return false;
  if ((value as { kind?: unknown }).kind === "adapted") return true;
  return Object.values(value).some((item) => adapted(item as DevValue));
}
export function observeDevCall<T>(metadata: DevMetadata, args: readonly unknown[], invoke: (frame: RuntimeFrame | undefined) => T, asynchronous = false, policy?: DevCallPolicy): T {
  const inherited = state.current && state.frames.get(state.current);
  if (inherited?.mode === "replay") {
    if (inherited.closed) throw latch(inherited);
    return withDevContext(inherited.frame, () => invoke(inherited.frame));
  }
  const configuration = state.configuration;
  if (!configuration || state.suspended) return invoke(undefined);
  const parent = inherited?.mode === "capture" && !inherited.closed ? inherited : undefined;
  if (!parent && !state.accepting) return withDevContext(undefined, () => invoke(undefined));
  activity(configuration, "invoked", metadata);
  const uncaptured = (): T => {
    let result: T;
    try { result = withDevContext(undefined, () => invoke(undefined)); }
    catch (error) { activity(configuration, "completed", metadata); throw error; }
    try {
      if (nativePromise(result, configuration)) trackPromise(result, () => activity(configuration, "completed", metadata), () => activity(configuration, "completed", metadata));
      else activity(configuration, "completed", metadata);
    } catch { /* Unsupported promises remain unobserved. */ }
    return result;
  };
  if (parent && (parent.metadata.generation !== metadata.generation || parent.metadata.environment !== metadata.environment)) {
    block(parent, "GENERATION_MISMATCH");
    return uncaptured();
  }
  if (state.pending.size >= MAX_PENDING) {
    if (parent) block(parent, "PENDING_LIMIT"); else report(configuration, "PENDING_LIMIT", metadata);
    return uncaptured();
  }
  // Analysis assumes the engine's own built-ins; a replaced one runs natively.
  if (!parent && !intrinsicsIntactThisTurn()) {
    report(configuration, "INTRINSIC_MODIFIED", metadata);
    return uncaptured();
  }
  const frame = {} as RuntimeFrame;
  const capture: Capture = {
    mode: "capture", frame, parent, configuration, metadata,
    arguments: undefined, bound: undefined, trusted: [], plainValues: !!policy?.plainValues, trace: [], bytes: 0, nextId: 0, pending: 0, children: 0,
    blocked: false, closed: false, completed: false, responses: new WeakMap(),
  };
  state.frames.set(frame, capture);
  state.pending.add(capture);
  if (parent) parent.children++;
  guarded(capture, () => {
    capture.bound = bindDevArguments(args, policy?.bindings, configuration);
    capture.arguments = encodeDevArguments(capture.bound, configuration);
  });
  // Built-ins in this target may call methods of an adapted instance natively.
  if (policy?.plainValues && adapted(capture.arguments)) block(capture, "UNSUPPORTED_VALUE");
  let result: T;
  try { result = withDevContext(frame, () => invoke(frame)); }
  catch (error) { finish(capture, "throw", error); throw error; }
  let promise = false;
  try { promise = nativePromise(result, configuration); } catch { block(capture, "UNSUPPORTED_VALUE"); }
  if (promise) {
    if (!asynchronous) block(capture, "UNSUPPORTED_VALUE");
    try { trackPromise(result as Promise<unknown>, value => finish(capture, "return", value), error => finish(capture, "throw", error)); }
    catch { block(capture, "UNSUPPORTED_VALUE"); close(capture); }
  } else {
    if (asynchronous) block(capture, "UNSUPPORTED_VALUE");
    finish(capture, "return", result);
  }
  return result;
}

function detach(frame: Capture): void {
  if (frame.closed) return;
  frame.closed = true;
  if (frame.parent) frame.parent.children--;
}
function close(frame: Capture): void {
  detach(frame);
  if (state.pending.delete(frame)) for (const notify of state.waiters) notify();
}
function finish(frame: Capture, kind: "return" | "throw", value: unknown): void {
  if (!frame.completed) {
    frame.completed = true;
    activity(frame.configuration, "completed", frame.metadata);
  }
  if (frame.closed) return;
  if (frame.pending || frame.children) block(frame, "INCOMPLETE_OBSERVATION");
  const { configuration, metadata, trace, plainValues } = frame, input = frame.arguments;
  const emit = (encoded: DevValue): void => {
    if (plainValues && adapted(encoded)) throw devValueError("UNSUPPORTED_VALUE");
    const observation: DevObservation = { ...metadata, arguments: input!, trace, completion: { kind, value: encoded } };
    if (new TextEncoder().encode(json(observation)).length > MAX_OBSERVATION_BYTES) throw devValueError("OVERSIZED_OBSERVATION");
    // Sinks own their copy: mutating a child's event must not corrupt an ancestor.
    try { configuration.onObservation(JSON.parse(json(observation)) as DevObservation); }
    catch { block(frame, "STORAGE_FAILURE", !frame.closed); }
  };
  let body: Promise<DevValue> | undefined;
  guarded(frame, () => {
    if (json(encodeDevArguments(frame.bound!, configuration)) !== json(input)) throw devValueError("MUTATED_INPUT");
    for (const { value: shared, sealed } of frame.trusted) if (json(encodeDevValue(shared, plainCodec(configuration))) !== sealed) throw devValueError("MUTATED_INPUT");
    // A fetched Response's body is a traced read, which replay cannot supply here.
    if (value && typeof value === "object" && frame.responses.has(value)) throw devValueError("UNSUPPORTED_VALUE");
    const encoded = encodeDevCompletion(value, configuration);
    if (encoded instanceof Promise) body = encoded; else emit(encoded);
  });
  if (!body) { close(frame); return; }
  // The callable has completed; only its Response body is still being read. The
  // frame stays pending so a flush waits, but its callers must not.
  detach(frame);
  void body.then((encoded) => { if (!frame.blocked) outsideCapture(() => emit(encoded)); })
    .catch((error: unknown) => block(frame, codeOf(error), false))
    .then(() => close(frame));
}
function ancestors(frame: Capture): Capture[] {
  const result: Capture[] = [];
  for (let current: Capture | undefined = frame; current; current = current.parent) {
    if (!current.closed && !current.blocked) result.push(current);
  }
  return result;
}
function append(frame: Capture, event: TraceEvent): void {
  const bytes = new TextEncoder().encode(json(event)).length;
  if (frame.trace.length >= MAX_EVENTS || frame.bytes + bytes > MAX_OBSERVATION_BYTES) throw devValueError("OVERSIZED_OBSERVATION");
  frame.bytes += bytes;
  frame.trace.push(event);
}

/** Native Response getters are used only for metadata, never to read or clone a body. */
function responseSnapshot(value: unknown, options: DevCodecOptions): Record<string, unknown> {
  if (!value || typeof value !== "object" || options.isProxy?.(value) || typeof Response === "undefined" || Object.getPrototypeOf(value) !== Response.prototype) throw devValueError("UNSUPPORTED_VALUE");
  // Browser/Node Response internal slots may be symbols. Own public overrides are unsupported.
  if (Reflect.ownKeys(value).some(key => typeof key === "string")) throw devValueError("UNSUPPORTED_VALUE");
  const get = (key: string): unknown => Object.getOwnPropertyDescriptor(Response.prototype, key)!.get!.call(value);
  const status = get("status");
  if (typeof status !== "number" || status < 200 || status > 599 || get("bodyUsed")) throw devValueError("UNSUPPORTED_VALUE");
  const headers = Array.from(Headers.prototype.entries.call(get("headers") as Headers));
  // Header names are privacy keys even though their wire representation is a tuple.
  encodeDevValue(Object.fromEntries(headers));
  return { status, statusText: get("statusText"), headers, url: get("url"), redirected: get("redirected"), type: get("type") };
}
function effectArguments(frame: Capture | Replay, operation: string, input: readonly unknown[]): DevValue {
  const options = frame.mode === "capture" ? frame.configuration : frame.options;
  if (options.isProxy?.(input) || !Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) throw devValueError("UNSUPPORTED_VALUE");
  const length = Object.getOwnPropertyDescriptor(input, "length")!.value as number;
  if (length > DEV_VALUE_LIMITS.nodes || Reflect.ownKeys(input).length !== length + 1) throw devValueError("UNSUPPORTED_VALUE");
  const args = Array.from({ length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor || !("value" in descriptor)) throw devValueError("UNSUPPORTED_VALUE");
    return descriptor.value as unknown;
  });
  if (operation.startsWith("Response.")) {
    if (args.length !== 1 || !args[0] || typeof args[0] !== "object") throw devValueError("UNSUPPORTED_VALUE");
    const handle = frame.responses.get(args[0]);
    if (!handle) throw devValueError("UNSUPPORTED_VALUE");
    return encodeDevValue([{ responseId: handle.id }], options);
  }
  if (operation === "process.env" || operation === "import.meta.env") {
    if (args.length !== 1 || typeof args[0] !== "string") throw devValueError("UNSUPPORTED_VALUE");
    encodeDevValue({ [args[0]]: null }, options);
  }
  if (operation === "fetch") {
    // No coercion of URL/Request objects, custom headers, or request bodies.
    if (typeof args[0] !== "string" || args.length > 2) throw devValueError("UNSUPPORTED_VALUE");
    if (args[1] !== undefined) {
      const init = args[1];
      if (!init || typeof init !== "object" || options.isProxy?.(init) || Object.getPrototypeOf(init) !== Object.prototype) throw devValueError("UNSUPPORTED_VALUE");
      const descriptors = Object.getOwnPropertyDescriptors(init);
      if (descriptors.body || descriptors.signal) throw devValueError("UNSUPPORTED_EFFECT");
      const method = descriptors.method;
      if (method && (!("value" in method) || typeof method.value !== "string" || !["GET", "HEAD"].includes(method.value.toUpperCase()))) throw devValueError("UNSUPPORTED_EFFECT");
      const headers = descriptors.headers;
      if (headers && "value" in headers && Array.isArray(headers.value)) {
        // Encoding first proves tuples are data before iterating them.
        encodeDevValue(headers.value, options);
        encodeDevValue(Object.fromEntries(headers.value), options);
      }
    }
  }
  if (devExternalDeclaration(operation) !== undefined) return encodeDevCallArguments(args, frame.bound?.requests, (value) => {
    if (!(value instanceof HeldResult)) return undefined;
    const call = value.calls.get(frame);
    if (call === undefined) throw devValueError("UNSUPPORTED_VALUE");
    return call;
  }, options);
  const encoded = encodeDevValue(args, options);
  if ((operation === "fs.readFile" || operation === "fs.readFileSync") && args[1] && typeof args[1] === "object") {
    const flag = Object.getOwnPropertyDescriptor(args[1], "flag");
    if (flag && flag.value !== undefined && flag.value !== "r" && flag.value !== "rs") throw devValueError("UNSUPPORTED_EFFECT");
  }
  // Analysis knows only the method's name. Any other receiver may run project
  // code, and an adapted option may hide a getter the native method reads.
  if (DEV_LOCALE_METHODS.has(operation) && (encoded.kind !== "array" || encoded.items[0]?.kind !== "date" || adapted(encoded))) throw devValueError("UNSUPPORTED_VALUE");
  return encoded;
}

/**
 * `awaited` is set by analysis for a declared call whose settled value is what
 * the code observes. Built-in operations have a fixed synchrony instead.
 */
export function devEffect<T>(frame: RuntimeFrame | undefined, operation: string, args: readonly unknown[], native: () => T, awaited = false): T {
  return runEffect(frame, operation, args, native, awaited);
}
/** Runs a declared call written directly as another declared call's argument. `devRelease` hands its result on. */
export function devHeld(frame: RuntimeFrame | undefined, operation: string, args: readonly unknown[], native: () => unknown): unknown {
  const held = new HeldResult();
  held.value = runEffect(frame, operation, args, native, false, held);
  return held;
}
/** The arguments the application's own call receives. */
export function devRelease(args: readonly unknown[]): unknown[] {
  return args.map((value) => value instanceof HeldResult ? value.value : value);
}
function runEffect<T>(frame: RuntimeFrame | undefined, operation: string, args: readonly unknown[], native: () => T, awaited: boolean, held?: HeldResult): T {
  const context = frame && state.frames.get(frame);
  const external = devExternalDeclaration(operation) !== undefined;
  const asynchronous = external ? awaited : asyncOperations.has(operation);
  // A declared call's result stands for everything it does, so project code it
  // runs is not part of this invocation's trace.
  const invoke = external && context?.mode !== "replay" ? () => withDevContext(undefined, native) : native;
  if (!context || state.suspended) return invoke();
  if (context.mode === "replay") return replayEffect(context, operation, args, asynchronous, held) as T;
  if (context.closed || context.blocked) return invoke();
  if (!supported(operation)) { block(context, "UNSUPPORTED_EFFECT"); return invoke(); }
  let sealed: string | undefined;
  const projections = ancestors(context).map(frame => ({ frame, id: frame.nextId++ }));
  if (held) for (const { frame, id } of projections) held.calls.set(frame, id);
  for (const { frame, id } of projections) guarded(frame, () => {
    const encodedArguments = effectArguments(frame, operation, args);
    if (frame === context) sealed = json(encodedArguments);
    append(frame, { kind: "call", id, operation, arguments: encodedArguments });
    frame.pending++;
  });
  const settle = (kind: "return" | "throw", value: unknown, settled: DevSettled | false = false): void => {
    let encoded: DevValue | undefined, snapshot: Record<string, unknown> | undefined;
    // Serialize an effect value once; project the same sealed value into ancestors.
    if (!context.blocked) guarded(context, () => {
      // The recorded result must be the call's whole influence on the caller.
      if (external && json(effectArguments(context, operation, args)) !== sealed) throw devValueError("MUTATED_INPUT");
      if (kind === "return" && operation === "fetch") snapshot = responseSnapshot(value, context.configuration);
      else encoded = held && kind === "return" ? { kind: "withheld" } : external ? encodeDevResult(value, context.configuration) : encodeDevValue(value, context.configuration);
    });
    for (const { frame, id } of projections) {
      if (frame.pending > 0) frame.pending--;
      if (frame.closed) continue;
      guarded(frame, () => {
        let result = encoded!;
        if (snapshot) {
          frame.responses.set(value as object, { id, used: false });
          result = encodeDevValue({ responseId: id, ...snapshot }, frame.configuration);
        }
        if (operation.startsWith("Response.") && args[0] && typeof args[0] === "object") {
          const handle = frame.responses.get(args[0]); if (handle) handle.used = true;
        }
        if (frame.plainValues && adapted(result)) throw devValueError("UNSUPPORTED_VALUE");
        append(frame, { kind, id, value: result, ...(settled && external ? { settled } : {}) });
      });
    }
  };
  let result: T;
  try { result = invoke(); } catch (error) { settle("throw", error); throw error; }
  let promise = false;
  try { promise = nativePromise(result, context.configuration); } catch { block(context, "UNSUPPORTED_VALUE"); }
  if (!promise && external && awaited && !context.blocked) {
    let then: unknown;
    try { then = thenMethod(result, context.configuration); } catch { block(context, "UNSUPPORTED_VALUE"); return result; }
    // Analysis admits only joined calls, so nothing but the join sees the wrapper.
    if (typeof then === "function") return lazyThenable(result, then, value => settle("return", value, "lazy"), error => settle("throw", error, "lazy")) as T;
  }
  if (promise) {
    if (!asynchronous) block(context, "UNSUPPORTED_EFFECT");
    try { trackPromise(result as Promise<unknown>, value => settle("return", value, true), error => settle("throw", error, true)); }
    catch { block(context, "UNSUPPORTED_VALUE"); }
  } else {
    if (asynchronous && !external) block(context, "UNSUPPORTED_EFFECT");
    settle("return", result);
  }
  return result;
}

/** The codec without Value Adapters. */
function plainCodec({ isProxy }: DevCodecOptions): DevCodecOptions { return isProxy ? { isProxy } : {}; }
/**
 * Runs a trusted package export. It is not analyzed, so only data may cross its
 * boundary: the code around it is analyzed as if every value it handles were data.
 */
export function devTrusted<T>(frame: RuntimeFrame | undefined, declaration: string, args: readonly unknown[], native: () => T): T {
  const context = frame && state.frames.get(frame);
  if (!context || state.suspended || (context.mode === "capture" && (context.closed || context.blocked))) return native();
  const codec = plainCodec(context.mode === "capture" ? context.configuration : context.options);
  const check = (inspect: () => void): void => {
    try { outsideCapture(inspect); }
    catch (error) {
      const code = codeOf(error);
      if (context.mode === "capture") { block(context, code); return; }
      context.mismatch ??= Object.assign(new Error(`${code}: trusted ${declaration} exchanged a value replay cannot check`), { code });
      throw latch(context);
    }
  };
  check(() => { encodeDevValue(args, codec); });
  let result: T;
  try { result = withDevContext(frame, native); }
  catch (error) {
    check(() => { if (!checkDevResponse(error, codec)) encodeDevValue(error, codec); });
    throw error;
  }
  check(() => {
    const sealed = json(encodeDevValue(result, codec));
    if (context.mode === "capture" && result && typeof result === "object") for (const current of ancestors(context)) current.trusted.push({ value: result, sealed });
  });
  return result;
}

function latch(frame: Replay, difference?: DevTraceDifference): Error {
  frame.mismatch ??= Object.assign(devValueError("TRACE_MISMATCH"), { difference: difference ?? {
    index: frame.cursor, reason: "sequence", ...(frame.trace[frame.cursor] ? { expected: frame.trace[frame.cursor] } : {}),
  } });
  for (const pending of frame.pending.values()) pending.reject(frame.mismatch);
  frame.pending.clear();
  return frame.mismatch;
}
function replayResponse(frame: Replay, id: number, input: unknown): Response {
  if (!input || typeof input !== "object") throw latch(frame);
  const value = input as Record<string, unknown>;
  if (value.responseId !== id || typeof value.status !== "number" || typeof value.statusText !== "string" || !Array.isArray(value.headers) ||
      typeof value.url !== "string" || typeof value.redirected !== "boolean" || typeof value.type !== "string") throw latch(frame);
  const response = new Response(null, { status: value.status, statusText: value.statusText, headers: value.headers as [string, string][] });
  const handle = { id, used: false };
  frame.responses.set(response, handle);
  for (const key of ["url", "redirected", "type"]) Object.defineProperty(response, key, { value: value[key], configurable: true });
  Object.defineProperty(response, "bodyUsed", { get: () => handle.used, configurable: true });
  return response;
}
function settlementValue(frame: Replay, event: TraceEvent & { kind: "return" | "throw" }, operation: string): unknown {
  const decoded = frame.values.get(event.id);
  return operation === "fetch" && event.kind === "return" ? replayResponse(frame, event.id, decoded) : decoded;
}
function pump(frame: Replay): void {
  if (frame.mismatch || frame.closed) return;
  // While recording, code awaiting a native promise continues right after its
  // settlement, but code awaiting a thenable continues a microtask later.
  const later: (() => void)[] = [];
  while (frame.cursor < frame.trace.length) {
    const event = frame.trace[frame.cursor]!;
    if (event.kind === "call") break;
    const pending = frame.pending.get(event.id);
    if (!pending) break;
    frame.cursor++;
    frame.pending.delete(event.id);
    try {
      const value = settlementValue(frame, event, pending.operation);
      const settle = (): void => { if (event.kind === "throw") pending.reject(value); else pending.resolve(value); };
      if (event.settled === "lazy") later.push(settle); else settle();
    } catch { pending.reject(latch(frame)); }
  }
  for (const settle of later) settle();
}
function replayEffect(frame: Replay, operation: string, args: readonly unknown[], asynchronous: boolean, held?: HeldResult): unknown {
  if (frame.mismatch || frame.closed || !supported(operation)) throw latch(frame);
  let encoded: DevValue;
  pump(frame);
  const call = frame.trace[frame.cursor];
  try { encoded = effectArguments(frame, operation, args); }
  catch { throw latch(frame, { index: frame.cursor, reason: "unrenderable", ...(call ? { expected: call } : {}), actual: { operation } }); }
  if (!call || call.kind !== "call" || call.operation !== operation || json(call.arguments) !== json(encoded)) throw latch(frame, {
    index: frame.cursor, reason: !call ? "additional" : call.kind !== "call" ? "sequence" : call.operation !== operation ? "operation" : "arguments",
    ...(call ? { expected: call } : {}), actual: { operation, arguments: encoded },
  });
  frame.cursor++;
  if (operation.startsWith("Response.")) {
    // A Response method invoked on an object the replay did not hand out is a
    // divergence, not an internal error: latch a clean mismatch rather than
    // dereferencing undefined and escaping as a raw TypeError. The recording
    // path (see devEffect above) already guards the same lookup.
    const handle = frame.responses.get(args[0] as object);
    if (!handle) throw latch(frame);
    handle.used = true;
  }
  if (devExternalDeclaration(operation) !== undefined) {
    held?.calls.set(frame, call.id);
    // Current source decides whether a promise is joined; the recording decides
    // whether there was one. An unjoined promise would hand the code its value early.
    const settlement = frame.trace.find((event) => event.kind !== "call" && event.id === call.id);
    const settled = settlement && settlement.kind !== "call" ? settlement.settled : undefined;
    // A withheld result has no value to give code that now reads it, and the reverse was recorded as a value.
    const withheld = settlement?.kind === "return" && settlement.value.kind === "withheld";
    if ((settled && !asynchronous) || (settlement?.kind === "return" && withheld !== !!held)) throw latch(frame, { index: frame.cursor - 1, reason: "sequence", expected: call });
    // The settlement is consumed only if the current source still starts the work.
    if (settled === "lazy") return Object.freeze({ __proto__: null, then: (resolve: (value: unknown) => void, reject: (error: unknown) => void): void => {
      if (frame.mismatch || frame.closed) { reject(latch(frame)); return; }
      frame.pending.set(call.id, { operation, resolve, reject });
      // The original may settle inside this call. Waiting a microtask would let
      // parallel work overtake it; the trace still decides whether it is next.
      pump(frame);
    } });
    asynchronous = settled === true;
  }
  if (asynchronous) {
    const promise = new Promise((resolve, reject) => { frame.pending.set(call.id, { operation, resolve, reject }); });
    // A replay mismatch may reject an unawaited effect; suppress engine-owned noise.
    void promise.catch(() => {});
    queueMicrotask(() => pump(frame));
    return promise;
  }
  const event = frame.trace[frame.cursor];
  if (!event || event.kind === "call" || event.id !== call.id) throw latch(frame);
  frame.cursor++;
  // This settlement may have been all that held back an earlier pending call.
  if (frame.pending.size) queueMicrotask(() => pump(frame));
  const value = settlementValue(frame, event, operation);
  if (event.kind === "throw") throw value;
  return value;
}

/** Fails once for a touch recorded since the last check, whether or not its throw was caught. */
function assertExternalsUntouched(): void {
  const declaration = state.externalTouch;
  state.externalTouch = undefined;
  if (declaration !== undefined) throw externalTouched(declaration);
}
/** Fails once for an unrecorded Request read since the last check, whether or not its throw was caught. */
function assertRequestsRecorded(): void {
  const member = state.requestRead;
  state.requestRead = undefined;
  if (member !== undefined) throw requestUnrecorded(member);
}
function requestUnrecorded(member: string): Error {
  return Object.assign(new Error(`REQUEST_NOT_RECORDED: the callable read \`${member}\` of a Request, of which a case records only the URL and method`), { code: "REQUEST_NOT_RECORDED" });
}
/** Restores a case's arguments for replay. */
export function replayDevArguments(args: DevValue, options: DevCodecOptions = {}): unknown[] {
  return decodeDevArguments(args, (member) => { state.requestRead ??= member; throw requestUnrecorded(member); }, options);
}
/** The recorded form of restored arguments, to detect a callable that changes them. */
export function sealReplayArguments(args: readonly unknown[], options: DevCodecOptions = {}): string {
  return json(encodeDevArguments(restoredDevArguments(args), options));
}
function externalTouched(declaration: string): Error {
  return Object.assign(new Error(`EXTERNAL_OUTSIDE_CALL: ${declaration} was used outside a recorded call during replay`), { code: "EXTERNAL_OUTSIDE_CALL" });
}
/** Stands in for a declared external in replayed modules. It can be passed around, but any use of it throws. */
export function devExternalStub(declaration: string): unknown {
  const touch = (): never => { state.externalTouch ??= declaration; throw externalTouched(declaration); };
  const traps = Object.fromEntries((Reflect.ownKeys(Reflect) as (string | symbol)[]).filter((key) => typeof key === "string").map((key) => [key, touch]));
  return new Proxy(function external() { /* never runs */ }, traps);
}
/** A namespace import whose declared exports are stubs; its other exports are the module's own. */
export function devExternalNamespace(namespace: object, stubs: Record<string, unknown>): unknown {
  return new Proxy(namespace, { get: (target, key) => typeof key === "string" && Object.hasOwn(stubs, key) ? stubs[key] : Reflect.get(target, key) });
}

function validateTrace(trace: readonly TraceEvent[], options: DevCodecOptions): TraceEvent[] {
  const invalid = (): never => { throw devValueError("TRACE_MISMATCH"); };
  const own = (value: object, key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && "value" in descriptor ? descriptor.value : invalid();
  };
  if (options.isProxy?.(trace) || !Array.isArray(trace) || Object.getPrototypeOf(trace) !== Array.prototype) return invalid();
  const length = own(trace, "length") as number;
  if (length > MAX_EVENTS || Reflect.ownKeys(trace).length !== length + 1) return invalid();
  const pending = new Map<number, string>();
  let previousId = -1, bytes = 0;
  const result: TraceEvent[] = [];
  for (let index = 0; index < length; index++) {
    const event = own(trace, String(index));
    if (!event || typeof event !== "object" || options.isProxy?.(event) || Object.getPrototypeOf(event) !== Object.prototype) return invalid();
    const id = own(event, "id"), kind = own(event, "kind"), keys = Reflect.ownKeys(event);
    if (!Number.isSafeInteger(id) || (id as number) < 0 || keys.some(key => typeof key !== "string")) return invalid();
    let parsed: TraceEvent;
    if (kind === "call") {
      const operation = own(event, "operation");
      if ((id as number) <= previousId || typeof operation !== "string" || !supported(operation) || keys.sort().join() !== "arguments,id,kind,operation") return invalid();
      const args = validateDevCallArguments(own(event, "arguments"), devExternalDeclaration(operation) !== undefined);
      if (args.kind !== "array") return invalid();
      pending.set(id as number, operation);
      previousId = id as number;
      parsed = { kind, id: id as number, operation, arguments: args };
    } else {
      const operation = pending.get(id as number), settled = keys.includes("settled");
      if ((kind !== "return" && kind !== "throw") || !pending.delete(id as number) || keys.sort().join() !== (settled ? "id,kind,settled,value" : "id,kind,value")) return invalid();
      if (settled && (![true, "lazy"].includes(own(event, "settled") as DevSettled) || devExternalDeclaration(operation!) === undefined)) return invalid();
      parsed = { kind, id: id as number, value: validateDevSettlement(own(event, "value"), devExternalDeclaration(operation!) !== undefined, kind === "return" && !settled), ...(settled ? { settled: own(event, "settled") as DevSettled } : {}) };
    }
    bytes += new TextEncoder().encode(json(parsed)).length;
    if (bytes > MAX_OBSERVATION_BYTES) return invalid();
    result.push(parsed);
  }
  if (pending.size) return invalid();
  return result;
}

/** The caller supplies an isolated module/realm; this never calls a native effect. */
export async function replayDevTrace(trace: readonly TraceEvent[], invoke: (frame: RuntimeFrame) => unknown, codecOptions: DevCodecOptions = {}, args: readonly unknown[] = []): Promise<unknown> {
  if (!intrinsicsIntact()) throw Object.assign(new Error("INTRINSIC_MODIFIED: a built-in the case relies on was replaced before replay"), { code: "INTRINSIC_MODIFIED" });
  assertExternalsUntouched();
  assertRequestsRecorded();
  const frame = {} as RuntimeFrame, bound = restoredDevArguments(args);
  // Finds the requests that declared calls refer to.
  encodeDevArguments(bound, codecOptions);
  const replay: Replay = {
    mode: "replay", frame, bound, trace: validateTrace(trace, codecOptions), cursor: 0, options: codecOptions,
    mismatch: undefined, closed: false, pending: new Map(), responses: new WeakMap(), values: new Map(),
  };
  // Preflight every adapted value before running application code, including throws.
  for (const event of replay.trace) {
    if (event.kind === "call") decodeDevTraceValue(event.arguments, codecOptions);
    else replay.values.set(event.id, decodeDevTraceValue(event.value, codecOptions));
  }
  state.frames.set(frame, replay);
  let result: unknown, thrown: unknown, didThrow = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(latch(replay)), 5000); });
  try { result = await Promise.race([withDevContext(frame, () => invoke(frame)), stalled]); }
  catch (error) { thrown = error; didThrow = true; }
  finally { clearTimeout(timer); }
  if (replay.cursor !== replay.trace.length || replay.pending.size) latch(replay, {
    index: replay.cursor, reason: "missing", ...(replay.trace[replay.cursor] ? { expected: replay.trace[replay.cursor] } : {}),
  });
  replay.closed = true;
  assertExternalsUntouched();
  assertRequestsRecorded();
  if (replay.mismatch) throw replay.mismatch;
  if (didThrow) throw thrown;
  return result;
}

/** Stop new roots and drain existing invocations. Timeouts report valueless blocks. */
export async function flushDevRuntime(timeoutMs = 5000): Promise<void> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw devValueError("INVALID_CONFIGURATION");
  state.accepting = false;
  if (!state.pending.size) return;
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout>;
    const done = (): void => {
      if (state.pending.size) return;
      clearTimeout(timer); state.waiters.delete(done); resolve();
    };
    timer = setTimeout(() => {
      state.waiters.delete(done);
      for (const frame of [...state.pending]) { block(frame, "INCOMPLETE_OBSERVATION"); close(frame); }
      resolve();
    }, timeoutMs);
    state.waiters.add(done);
    done();
  });
}

export function runtimeProfile(environment: DevEnvironment): DevRuntimeProfile {
  const intl = Intl.DateTimeFormat().resolvedOptions();
  const host = globalThis as typeof globalThis & { process?: { versions?: { node?: string } } };
  return {
    environment,
    runtime: environment === "node" ? `node:${host.process?.versions?.node ?? "unknown"}` : `browser:${globalThis.navigator?.userAgent ?? "unknown"}`,
    timezone: intl.timeZone, locale: intl.locale,
  };
}
