# Development recording

Development capture observes natural calls in a local Vite application. It saves reviewed characterization cases using this contract:

`callable + arguments + ordered external reads → return or throw completion`

Each live invocation calls the real source once. Two calls to `quote(10)` can therefore record different `Math.random()` values and different returns. Replay consumes the external trace belonging to each case, without contacting the original source. Extra, missing, reordered, or changed effect calls fail with `EFFECT_TRACE_MISMATCH`, even when application code catches the immediate error.

## Start and attach

Use Node 22 and add the development plugin to the Vite configuration your application runs:

```ts
import { defineConfig } from "vite";
import { replaylock } from "replaylock/vite";

export default defineConfig({ plugins: [replaylock({ dev: true })] });
```

```sh
replaylock scan --dev
replaylock record -- npm run dev
```

Use the application normally. Ctrl-C stops new capture, allows up to five seconds for in-flight calls and browser delivery, and forms pending candidates. A launch recording also stops its child server. To keep an existing server running, attach instead:

```sh
replaylock record --attach http://localhost:5173/
```

The URL must be local HTTP and include the configured Vite base path. Attach requires the plugin to be installed and the CLI to run in the same project directory. The plugin publishes an owner-only discovery file under `.replaylock/dev/`; control requests use its token and browser delivery uses a separate session token. The collector rejects remote hosts and foreign origins. Multiple tabs can contribute to one session; acknowledged envelopes are deduplicated after delivery retries. A bounded browser `sessionStorage` queue retains unacknowledged envelopes across reloads and removes them after acknowledgement. If that storage is unavailable, capture reports a warning and uses its in-memory queue.

Then review and verify:

```sh
replaylock review
replaylock verify
```

Review shows the explicit arguments, full external trace, completion, and provenance. Accept, reject, or skip each candidate. Exact comparison is the default; numeric tolerance is an explicit per-case review choice. Changing an accepted expectation requires a displayed replacement and confirmation. Recording and verification never update accepted expectations automatically.

## Selection and configuration

Automatic selection includes supported module exports, private module functions, and named nested functions whose behavior does not depend on an enclosing invocation. Private replay locators use lexical names, so moving lines does not invalidate a case. A nested function is replayed without calling its enclosing owner. Captured enclosing variables, `this`, generators, unknown callbacks, timers, detached work, writes, streams, mutable module state, and module initialization a function can observe remain ineligible.

Parameters may use destructuring patterns and defaults that are literal data (such as `({ page = 1 } = {})` or `(separator = ", ")`), including module constants initialized with inert literal data, because they bind before capture begins. Computed pattern keys and effectful or mutable-binding defaults are unsupported. Stable `var`/`let` function bindings are eligible only when the binding is never reassigned. Recording keeps argument values as passed, before any default applies, and replay applies the current defaults. An error thrown while binding parameters happens before capture and is not recorded.

An argument bound by an object pattern, such as the `({ params })` of a route loader, is recorded as only the properties the pattern names, so a `Request` or a context object beside them does not block the recording. This applies to the top level of a plain-object argument: the named properties are recorded whole. A function that declares no parameters records nothing of a plain object passed to it, as frameworks do for a loader that ignores its arguments. A pattern with a rest element, an array pattern, and an ordinary parameter record the whole argument. If the function later reads a property the case did not record, `verify` exits `2` with `ARGUMENT_NOT_RECORDED`; record it again. A named property that is an accessor blocks the recording with `UNSUPPORTED_VALUE`.

A function is eligible only when every function it can run is analyzed as a call. Anonymous functions and methods in its body, and project or built-in functions used as values rather than called, report `FUNCTION_VALUE`: a `toString`, `valueOf`, iterator, or callback can be invoked implicitly, outside effect interception. Reading host state that is not a traced effect, such as `process.argv`, `process.platform`, an unknown member of `Math`, or a Node builtin other than the traced `fs`, `crypto`, and `perf_hooks` reads, reports `AMBIENT_STATE`.

Deterministic built-ins that run no user code are supported: `JSON.parse` without a reviver, `JSON.stringify` without a replacer function, `Object.keys`, `values`, `entries`, `fromEntries`, `hasOwn`, `getOwnPropertyNames`, `isFrozen`, and `freeze` (which still counts as mutating an argument it freezes), `Array.from` without a mapping function, `Array.of`, `Date.UTC`, the URI encoding functions, and `new Map`, `Set`, `URL`, `URLSearchParams`, `RegExp`, and `Response`. At module scope they are safe initializers when every argument is literal data or a constant holding it, such as `const LIMITS = new Map([["small", 1]])`; any other module-scope call is still unsafe module initialization. A function may read a module-private lookup table: a non-exported constant holding flat literal data (a record or array of primitives, `Object.freeze` of one, or a `Map` or `Set` of primitives) that no code in its module writes, passes to another function, returns, or aliases. Any other module-level object remains mutable module state.

Built-in methods are allowed by name on values the function computes or receives: string methods such as `trim`, `split`, `replace`, `padStart`, and `slice`; array methods such as `map`, `filter`, `reduce`, `find`, `some`, `join`, `includes`, and `toSorted`; `Map`, `Set`, and `URLSearchParams` reads such as `get` and `has`; `toFixed` and the other number formatters; `Date` `getTime`, `toISOString`, and `getUTC*`; `toString`, `valueOf`, and `hasOwnProperty`; and `test`/`exec` on a regular expression literal or local constant without the `g` or `y` flag. Methods that change their receiver (`push`, `sort`, `splice`, `set`, `add`, and similar) are allowed only on a value the invocation itself created, such as an array literal, a spread copy, `new Map()`, or the result of `map`, `slice`, or `split`. `toLocaleString`, `toLocaleDateString`, and `toLocaleTimeString` are [recorded reads](#supported-external-reads); the other `toLocale*` methods and `localeCompare` remain unsupported. Module lookup tables may be read through these methods when they take no callback.

A callback passed to one of these methods must be an inline, synchronous function or a built-in such as `Boolean` or `Number`; it is analyzed as part of the calling function. Such a callback runs synchronously inside the calling invocation, so its traced effects, including those of project functions it calls, are recorded and replayed with the caller's. A callback may assign the calling function's locals and mutate values the invocation created, but not its parameters, their elements, or module state.

These built-ins, and `JSON.stringify`, `Array.from`, and the other built-ins that invoke methods of their arguments, could run a Value Adapter class's own methods. A function that uses them therefore refuses adapted values: recording blocks such a call with `UNSUPPORTED_VALUE`, and `verify` reports an accepted case with adapted values for such a target as `REPLAY_SAFETY_REGRESSION`.

Imports resolve as Vite resolves them in development: package `exports` and `#` subpath `imports` use each environment's configured resolve conditions, and conditions the host does not use are skipped. Without the host's conditions (for example, analysis outside a Vite server), an unrecognized condition still fails closed. Stylesheet, image, font, media, text, and JSON imports, and `?url`, `?raw`, and `?inline` imports, run no code and do not make a module unsafe; reading a value such an import binds, such as JSON data or a CSS module's class map, reports `UNKNOWN_MODULE`. `?worker` and WebAssembly imports remain unsupported.

Module initialization runs whenever a module is imported, including when `verify` imports a case's module, so each module-scope effect makes ineligible exactly what can observe it:

- A global effect makes every function in its module, and in every module that imports it, ineligible: logging, I/O, network, timers and listeners, dynamic code evaluation, `import()`, top-level `await`, writing to a built-in, a prototype, or a host global such as `window.onerror`, and passing the global object or a built-in to unknown code. A side-effect-only import (`import "./setup"`) of a module with global or unbound effects, or of a module that does not resolve, counts as a global effect of the importer.
- In the browser, project code that reads `process` while loading counts as a global effect, because the read throws there. `process.env.NODE_ENV`, names your Vite `define` supplies, and reads behind a `typeof process` test do not count; a polyfill plugin is not recognized. This typically affects a route file's browser functions: the framework removes its server imports from the page, but `verify` loads the file as written.
- An unbound statement, such as a top-level `register("plugin")` call or a conventionally private global registration like `window.__version = "1"`, makes every function in its module and every reference to that module's bindings ineligible.
- An effect in one declaration's initializer, such as `const bootedAt = Date.now()`, `const schema = z.object({ ... })`, or `const { API_URL } = process.env`, makes only references to that declaration ineligible. So does defining, freezing or sealing properties of an object the initializer itself creates from plain literals, as bundlers do for namespace objects (`Object.freeze(Object.defineProperty({ ... }, Symbol.toStringTag, { value: "Module" }))`), and reading a built-in object's keys with `Object.keys`, `getOwnPropertyNames`, `hasOwn` or `isFrozen`. This includes references through other initializers, re-exports, and namespace imports. An unresolved named, default, or namespace import likewise affects only references to its bindings.

A function that observes none of them is eligible. Their code still runs natively when `verify` imports the module, as it would in any test that imports it; a failure there exits `2`, and a built-in they replace is reported as `INTRINSIC_MODIFIED`.

Ordinary `async`/`await`, analyzed local calls, and supported `Promise.all` calls retain their own invocation context. Nested traces include their children's reads. Parent and child observations can each become independent cases. Browser execution and Node execution produce separate cases.

Configuration belongs in `replaylock.config.ts` (or a supported JavaScript configuration extension):

```ts
import { defineReplayLock } from "replaylock";

export default defineReplayLock({
  capture: {
    mode: "automatic", // Use "annotated" to require @replaylock capture.
    include: ["src/**"],
    exclude: ["src/generated/**"],
  },
  effects: {
    randomness: true,
    time: true,
    fetch: true,
    filesystem: true,
    environment: ["APP_REGION", "VITE_REGION"],
  },
  replay: {
    environment: {
      SESSION_SECRET: "synthetic-replay-placeholder",
      VITE_REGION: "test-region",
    },
  },
  valueAdapters: [],
});
```

Randomness, time, fetch, and filesystem reads default to enabled. No environment variables are enabled by default. Include defaults to project source; dependency, output, test, configuration, and ReplayLock data directories are excluded. Supplying an exclusion list replaces that default list. Source `@replaylock exclude <reason>` directives still apply. Development mode does not treat `assume-pure` as permission to replay an unrecognized effect.

`replay.environment` supplies explicit string placeholders before verification imports project modules. It overrides those keys in the isolated worker's `process.env` and in Vite's `import.meta.env`, for Node and browser cases. Use synthetic values suitable for module initialization, such as a session-storage constructor's required configuration. Replay does not run your server entry's `dotenv/config` setup, load secret defaults, or fetch missing values. Other worker environment keys retain the normal process environment; runtime timezone and locale remain those recorded in the case.

Supply a plain object with enumerable string data properties. Prototype keys (`__proto__`, `constructor`, `prototype`) and runtime-managed names (`NODE_ENV`, `NODE_OPTIONS`, `TZ`, `LANG`, `NO_COLOR`, `FORCE_COLOR`, `DEV`, `PROD`, `MODE`, `SSR`, `BASE_URL`) are rejected, case-insensitively, because they configure the verification worker or Vite/Vitest rather than application initialization.

This configuration does not enable capture of environment reads. `effects.environment` separately selects keys read during a callable's invocation, and replay consumes their recorded trace values even when a different initialization placeholder is configured. A callable that observes an effectful initializer remains ineligible. Optional missing keys do not require placeholders. If module import fails after reading missing keys through `process.env` in Node or `import.meta.env` in either realm, verification exits `2` with `REPLAY_ENVIRONMENT_MISSING`, the module and key names, and guidance to configure placeholders; it does not display those keys' values. Missing reads are tracked only during module import and do not become invocation trace events.

Analysis recognizes lexical aliases of supported builtins and local imports. Vite string aliases are resolved with exact and slash-prefix matching. User regex aliases and custom alias resolvers block development instrumentation; framework-specific virtual modules remain ineligible when static analysis cannot establish their source. `scan --dev` reports both Node and browser findings without invoking target functions.

Browser missing-key diagnostics instrument project modules, not optimized or external dependency code. Placeholders are still supplied to the worker environment; failures wholly inside such dependencies retain ordinary infrastructure diagnostics. This diagnostic boundary does not make those imports safe or relax analyzer admission.

## Supported external reads

| Source | Captured behavior |
| --- | --- |
| `Math.random()`, `crypto.randomUUID()` | Each invocation's fresh result, including supported Node crypto imports |
| `Date.now()`, `new Date()`, `Date()`, `performance.now()` | The observed clock value; explicit-argument Date construction stays ordinary computation |
| `fetch(url, init?)` | String URLs using GET/HEAD, visible response status, headers, URL, redirect and type metadata |
| `response.json()`, `.text()`, `.arrayBuffer()` | Only the body reader actually called by the application; the recorder never consumes an extra body |
| `fs.readFileSync`, `fs/promises.readFile`, `fs.promises.readFile` | Returned text/bytes or thrown/rejected read errors |
| `process.env.NAME`, `import.meta.env.NAME` | Individually configured keys, read during the invocation |
| `date.toLocaleDateString()`, `.toLocaleTimeString()`, `.toLocaleString()` | The formatted text, with the date and the locale arguments as its inputs. Replay returns the recorded text, so a case passes on a machine with another locale or time zone. Only a `Date` receiver is supported; any other blocks the recording with `UNSUPPORTED_VALUE` |

Fetch requests with bodies, abort signals, `Request`/`URL` objects, unsupported headers, opaque responses, stream readers, or writes remain unsupported. Callback-based filesystem APIs and arbitrary scheduling are excluded. Replay does not fall back to real I/O when the trace fails to match. Disabling an effect family makes dependent callables ineligible rather than silently recording an uncontrolled read.

## Declared external calls

A function that calls framework or project code ReplayLock cannot analyze is normally ineligible. Declare such a call to record its result as an input instead:

```ts
effects: {
  external: ["react-router#useNavigation", "#app/utils/auth.server.ts#getUserId"],
},
```

Each entry is `<specifier>#<export>`, split at the last `#`; use `default` for a default export. Nothing is declared by default. A specifier resolves from the project root as Vite resolves it, so a relative import of the same file matches too. A malformed entry fails with `INVALID_POLICY`.

Declaring a call states that its result is its whole influence on the caller. ReplayLock records its arguments and its result or thrown error, and does not check what else it does. Results are recorded as copies, so do not declare a call whose caller relies on object identity between results, or on a returned object or an argument changing later. Replay never runs it: calls must match the recorded order and arguments exactly (`EFFECT_TRACE_MISMATCH` otherwise), and imports of declared bindings are replaced by stubs. A module is not loaded during replay if everything project code imports from it is declared; an installed package that imports it still loads it, and is analyzed as usual. Whether the call returned a promise is recorded too, so removing an `await` fails.

Direct calls (`useNavigation()`) and static member chains (`session.user.name(...)`, with `session` declared) are supported. A call that returns a promise must be awaited, returned from an `async` function, or passed directly in a `Promise.all` array; its settled value is recorded. These uses are refused:

| Use | Code |
| --- | --- |
| A function passed to a declared call, at any depth | `FUNCTION_VALUE` |
| A declared binding used other than by calling it: aliased, returned, passed on, or read as data. For a namespace import, any use except `namespace.member` | `FUNCTION_VALUE` |
| A declared name that reaches the caller through one of several `export *` statements when another may provide the same name | `FUNCTION_VALUE` |
| An optional call, spread arguments, or a computed member | `UNKNOWN_CALL` |
| A declared call inside code ReplayLock does not instrument, such as a package | `UNINSTRUMENTED_EFFECT` |
| Module-level code that uses a declared binding other than to re-export it | `EFFECTFUL_INITIALIZATION` |
| A call that changes its arguments (blocks the recording) | `MUTATED_INPUT` |
| A result with methods, a `Response` with a body, or another value the codec does not support (blocks the recording); a built-in function passed as an argument | `UNSUPPORTED_VALUE` |
| A promise that is not joined as described above (blocks the recording) | `UNSUPPORTED_EFFECT` |

A call may also return a promise-like object, such as a Prisma query, whose work starts when it is awaited. Recording forwards the one `then` call that the `await` makes, so the query runs exactly once, and records the value or the rejection. One that settles immediately inside `then`, rather than after I/O, can make unchanged code fail with `EFFECT_TRACE_MISMATCH` when several such calls run in parallel with native promises. An object whose `then` is an accessor, and a subclass of `Promise`, block the recording with `UNSUPPORTED_VALUE`. A rejection is recorded only when the error is a built-in type: a library's own error class, such as Prisma's, needs a [Value Adapter](value-adapters.md).

Two cases are not refused while recording. Module-level code that reaches a declared call through a function it calls, or through a decorator, fails verification with `EXTERNAL_OUTSIDE_CALL`. With Vite's `preserveSymlinks`, a linked workspace package is treated as installed, so its declared calls are neither recorded nor replaced and run for real during replay.

`verify` exits `2` with `EXTERNAL_UNDECLARED` when a case depends on a call the configuration no longer declares, and with `EXTERNAL_OUTSIDE_CALL` when replayed code uses a stub outside a recorded call, even if it catches the error.

Review labels a case `Pass-through` when its completion equals one recorded declared result, and prints their share of the accepted cases with declared calls. A pass-through case protects the arguments of its calls and little else, so prefer cases whose function computes something from what it read. To see what a declaration would make eligible before configuring it, run `npm run yield:dev -- --root <project> --external <specifier>#<export>` from a ReplayLock checkout.

### A database-backed loader

Declaring the database client is usually enough for a loader's own module, and `trustedPackages` covers a small helper whose code analysis cannot follow:

```ts
export default defineReplayLock({
  effects: { external: ["#app/utils/db.server.ts#prisma"] },
  trustedPackages: [
    { package: "@epic-web/invariant", exports: [{ export: "invariantResponse", versions: "^1.0.0" }] },
  ],
});
```

Other imports of the module still count. If one runs global effects while loading, such as an error-reporting SDK, the loader stays ineligible with `EFFECTFUL_INITIALIZATION` until the names imported from it are declared too.

### Passing one declared call's result to another

In `client.run(buildQuery(term))`, with both calls declared, your function never sees what `buildQuery` returned. The result is therefore not recorded, and may be any value, such as a query object with private state. The case records that the outer call received the result of the inner one, and still asserts the inner call's arguments. This applies only when the inner call is written directly as an argument and returns something other than a promise. Moving the result to a variable first makes your function able to read it, so it must then be recordable, and existing cases fail with `EFFECT_TRACE_MISMATCH`.

### Requests

A `Request` in a function's arguments is recorded as its URL and method only. Its headers and body are never written to a case, so a session cookie cannot reach the repository. When the function passes that `Request` to a declared call, directly or inside an object or array, the case records which argument it was:

```ts
export async function loader({ request }) {
  await requireAnonymous(request); // recorded as "the request at $0.request"
  return {};
}
```

| Use | Result |
| --- | --- |
| Reading a header or another member of a value analysis knows is a `Request`: an annotated parameter, or `request.headers.get()` on an argument named `request` or `req` | `REQUEST_READ`, ineligible |
| Any other read beyond `url` and `method` | Recorded, then `verify` exits `2` with `REQUEST_NOT_RECORDED`, even if the code catches the error |
| A URL with a `code`, `otp`, `state` or `token` parameter, a secret-like parameter name or value, or credentials | Blocked with `SENSITIVE_VALUE`. A secret in the path is not detected |
| A `Request` passed on by a function whose own arguments do not hold it, or one with properties the application added | Blocked with `UNSUPPORTED_VALUE` |

To capture a function that needs the session, declare the helper that reads the cookie, such as `#app/utils/auth.server.ts#getUserId`. It must be imported from another module: a call within one module is not recognized as declared.

## Trusted packages

Recording uses the same [`trustedPackages`](trusted-packages.md) catalog as the annotated workflow. A direct call of a trusted export, by name or as `namespace.member`, is not analyzed for unknown code. Unlike a declared external, it runs for real during replay, and its result is not recorded.

- The lockfile must pin a version inside the range, and the installed files must be that version. Otherwise the entry is ignored and the call is analyzed like any other, which usually makes the callable ineligible.
- Trusting an export vouches that it is deterministic and does no I/O, because it runs for real during `verify`. ReplayLock refuses it when analysis happens to find a clock, random, environment, or I/O read in the export or in functions it can follow from there. It does not look for effects elsewhere: in methods of a module-level object, callbacks, CommonJS modules, or Node built-ins it does not recognize, such as `child_process`. Read the export before trusting it.
- Initialization effects of an ES module package still count; those of a CommonJS package are not analyzed. When anything is declared external, trust is refused with `UNINSTRUMENTED_EFFECT` for a package that can load a declared module, or that loads modules by a computed name or through `createRequire`.
- Arguments, results, and thrown errors must be plain data; a thrown `Response` is allowed. Passing the export as a value, or passing it a function, is refused with `FUNCTION_VALUE`. Changing an object it returned blocks the recording with `MUTATED_INPUT`, because the package may share that object between calls.

## Values and privacy

V2 adds `undefined`, Date values, byte buffers, `FormData`, and structured errors to bounded plain arrays/objects, primitives, and explicit Value Adapters. Browser adapter modules must be browser-compatible and import their class definitions through the same application graph. The same adapter definitions are loaded in the browser during verification. Node-only adapter code cannot be used for a browser case.

`FormData` keeps its entry order and repeated names. Only text entries are supported: a `File` entry's contents cannot be read synchronously, so it is refused with `UNSUPPORTED_VALUE`. Entry names and values pass the same privacy checks as object keys and strings, so a form with a `password` field is refused with `SENSITIVE_VALUE`.

A declared call may return or throw a `Response` without a body, such as a redirect. A function may return or throw a whole `Response`, such as a loader's 404. Its status, status text, headers, and body text are recorded and compared; the caller's `Response` is not consumed. The body must be UTF-8 text built from data, such as a string. An ordinary `ReadableStream` the application made is refused without being read. One created with `type: "bytes"` cannot be told apart from data, so recording may read up to five chunks of it. These block the recording: a streaming or binary body, a multipart body, a `Response` that came from `fetch` or `Response.error()`, and a `Response` inside another value (`UNSUPPORTED_VALUE`); and a `Set-Cookie` header, a header or JSON property with a secret-like name, and a redirect URL carrying a `code`, `state`, or token, including inside a nested URL (`SENSITIVE_VALUE`). A function that calls the static `Response.json()` is ineligible; `new Response()` is supported.

Adapters are trusted synchronous, deterministic, side-effect-free project code; registration does not override effect analysis. Runtime encoding rejects unsupported instances, accessors, cycles, and changed arguments. Node can detect and reject Proxies. Browsers provide no general Proxy detector, so the browser contract requires ordinary data objects and arrays: it cannot guarantee non-interference for arbitrary Proxy inputs.

Limits apply before browser transport and again at ingestion: depth 20, 10,000 value nodes, 256 KiB per observation, and 1,000 pending unique inputs. The browser also bounds its unacknowledged queue. Sensitive keys and recognizable secrets in arguments, read values, metadata, errors, and adapter payloads block persistence and produce a value-free diagnostic. These checks are defense in depth, not a guarantee. In particular, names, email addresses, and other personal data in database rows are not detected and are written to case files. Use synthetic development data and inspect every candidate before committing it. There is no telemetry or external upload.

## HMR, interruption, and artifacts

Source changes create new generations. For each extended input, the latest completed generation supplies its candidate; unrelated inputs remain available. An invocation mixing source generations or missing a completion is blocked. Case identity includes the callable, environment, arguments, and trace, and excludes the output, session, generation, and provenance.

Completed envelopes are sealed under `.replaylock/observations/dev-sessions/<session-id>/`. Pending V2 candidates live in `.replaylock/observations/pending-v2/`; reviewed V1 and V2 cases coexist in `.replaylock/cases/`. Keep observations and discovery files ignored by Git. Production builds inject neither recording helpers nor synthetic replay exports.

If the server crashes, stop the owning server process and recover only the completed envelopes:

```sh
replaylock record --recover <session-id>
```

Recovery marks candidate provenance as partial. It does not reconstruct interrupted calls or automatically accept anything, and it refuses sessions whose owning process is still alive or that already have a completion result.

## Verification and diagnostics

V2 verification statically requalifies locators and current source before invoking a target, then uses a fresh process per case. Browser cases additionally run in headless Chromium with the recorded locale and timezone. Install the optional browser dependencies if omitted, then install the browser executable:

```sh
npm install --save-dev @vitest/browser-playwright@4.1.11 playwright@1.63.0
npx playwright install chromium
```

Node-only recording and replay do not need Chromium. On Linux CI, `npx playwright install --with-deps chromium` also installs its system dependencies. Browser replay uses Vite configuration and plugins while removing capture plugins and the project's ordinary test selection/setup.

Exit `0` means success; `1` means behavior changed; `2` means policy, capture, schema, provider, or replay infrastructure failed. Useful additional diagnostics include `EFFECT_TRACE_MISMATCH`, `UNSUPPORTED_EFFECT`, `RUNTIME_PROFILE_MISMATCH`, `BROWSER_PROVIDER_MISSING`, `BROWSER_PROVIDER_FAILED`, `PENDING_LIMIT`, `INCOMPLETE_OBSERVATION`, `SESSION_PARTIAL`, `EXTERNAL_UNDECLARED`, `EXTERNAL_OUTSIDE_CALL`, `ARGUMENT_NOT_RECORDED`, and `INTRINSIC_MODIFIED`.

Captured functions run built-ins such as `JSON`, `Math`, and array and string methods natively, so recording and replay require the engine's own built-ins. If code replaces, adds to, or removes a property of a core built-in or prototype after the runtime loads, or a built-in it relies on is not native when it loads, recording skips the call with an `INTRINSIC_MODIFIED` block and replay fails with `INTRINSIC_MODIFIED` (exit `2`). Polyfills that replace existing built-ins therefore disable capture. Libraries may add members to namespace objects and constructors, such as reflect-metadata's `Reflect.defineMetadata`, once the runtime has loaded: analysis never relies on uncatalogued members. An added well-known symbol such as `Symbol.hasInstance` still counts, as does any prototype change. Traced effects such as `Math.random` and `Date.now` are exempt because every call is intercepted. The original annotated Vitest workflow (`replaylock()` and `replaylock record -- vitest run`) keeps its V1 behavior.

## Retaining a useful sample

Development capture defaults to 20 distinct cases per callable and realm, with at most two per explicit-input/effect-structure group. Each application invocation still obtains fresh native random/time/read values. Retained cases keep the exact arguments, external-read trace and completion from that invocation.

```js
export default defineReplayLock({
  capture: { retention: { maxPerCallable: 20, maxPerGroup: 2 } },
});
```

Use `retention: false` to disable sampling. Limits are positive integers satisfying `maxPerGroup <= maxPerCallable <= 1000`; omitted fields use the defaults. Existing pending cases consume capacity; reducing limits does not delete them. Groups include canonical explicit arguments and ordered effect operations and call/settlement relationships. External values, effect arguments and the callable completion do not define the group. Admission uses the first distinct full input identities within capacity, so changing only the output cannot rescue an omitted input. Other inputs and callables retain their own capacity. Policy omissions alone do not make capture partial.

Accepted input identities remain eligible for replacement review, even when their group is full. Same-generation conflicting completions still block a candidate; later completed generations preserve the existing selection rule. Global project/transport safety limits continue to apply. A session saves its resolved policy and a bounded admission ledger. Recovery restores sealed observations under that original policy, even if current configuration changed; sessions recorded before retention existed retain their legacy behavior.

Review shows candidates grouped by callable, realm, explicit input and effect structure. Approval still applies to individual cases (or the existing explicit file batch decision); replacements still require confirmation.

## Explaining what happened

```sh
npx replaylock scan --dev --json
npx replaylock report --session <session-id>
npx replaylock report --session <session-id> --json
```

Scan JSON has `schemaVersion: 1` and an `environments` array containing targets, exclusions and the source graph digest. Diagnostics include one-based source positions and bounded call/dependency cause chains. Session reports also have `schemaVersion: 1`; they are stored separately in `report.json` beside the session's sealed observations, with no change to accepted V2 case files.

Rows distinguish eligible/unexercised functions, eligible/observed functions and blocked functions whose execution is unknown because they were never instrumented. Invocation counts precede argument encoding, so a runtime value rejection is visible. Rows include completions, retained cases, duplicates, policy omissions and diagnostic counts. Browser count batches use the same acknowledged sequence protocol as observations; retries do not add counts twice. Active reports are provisional; lost transport, incomplete shutdown and recovery make completeness explicit. `countsComplete` never infers delivered counts merely from saved observations.

Reports project static callable/realm/generation information and aggregate counters. They exclude recorded arguments, effect values and results. Replay failures separately retain the existing `OUTPUT_MISMATCH` / `EFFECT_TRACE_MISMATCH` codes and exits, adding the first differing completion path or trace index/operation and bounded safe expected/actual excerpts. Tolerance decisions and output explanations use the same comparator. Sensitive or unsupported actual values yield a value-free explanation; a caught effect mismatch remains latched.

See [performance and conformance](performance.md) for repeatable maintainer checks and [public pilot evidence](pilots/README.md) for measured application compatibility.
# Middleware HTTP hosts

When Express or another Node HTTP host owns the listener, pass that server through Vite's existing middleware configuration. Mount Vite at its configured base path and let the application own listening and shutdown:

```js
import { createServer as createHttpServer } from 'node:http';
import { createServer as createViteServer } from 'vite';
import { replaylock } from 'replaylock/vite';

const http = createHttpServer(app);
const vite = await createViteServer({
  plugins: [replaylock({ dev: true })],
  server: { middlewareMode: { server: http }, hmr: { server: http } },
});
app.use(vite.middlewares);
http.listen(3000, '127.0.0.1');
```

The HMR setting carries browser stop acknowledgements on the same listener and avoids a separate shared WebSocket port. ReplayLock discovers the listener whether it starts before or after Vite. Use the normal `replaylock record -- npm run dev` or `record --attach http://127.0.0.1:3000/` command. Control requests still require the local session token. Closing either Vite or the external listener removes discovery metadata; closing Vite does not close the application's listener. Only plain HTTP listeners reachable over loopback are supported. `middlewareMode: true` alone does not identify an external server.

Development transforms only consider modules with eligible authored callables in the current source analysis. Excluded modules pass through without analyzing generated overlays; eligible modules still revalidate transformed code before instrumentation. Source edits and dependency changes refresh admission. Session-report diagnostic messages contain their diagnostic code; callable names and source positions remain separate structured fields.
