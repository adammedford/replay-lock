<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" alt="StillHolds" width="350">
</picture>

### You approved this behavior. Does it still hold?

Record what your functions do, review each result once, and fail CI when one changes.

[![CI](https://github.com/adammedford/replay-lock/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/adammedford/replay-lock/actions/workflows/ci.yml)
[![Node.js 22](https://img.shields.io/badge/node-22-0969da)](#status)
[![MIT license](https://img.shields.io/badge/license-MIT-59636e)](LICENSE)
[![No telemetry](https://img.shields.io/badge/telemetry-none-59636e)](#artifacts-and-privacy)

</div>

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
  <img src="docs/assets/hero-light.svg" alt="A change from >= to > in a shipping rule. vitest run still passes, because the test only checks the result's type. stillholds verify exits 1: OUTPUT_MISMATCH, src/shipping.ts#shippingFor, expected 0, received 799." width="860">
</picture>
</p>

<p align="center"><sub>The test only checks that the result is a number, so it can't see this change. The case you approved can. <a href="#try-it">Try it</a> yourself.</sub></p>

StillHolds watches calls your code already makes, during local development or a Vitest run. You accept or reject each result, and `verify` replays the accepted ones in isolation. What you keep is a **reviewed characterization case** (or regression case), not a generated correctness test: it says what the code did and that a person approved it, not that it was right.

It isn't session replay, and it never updates an accepted case on its own.

## Try it

StillHolds isn't on npm yet, so build it from a clone. You need Node 22.

```sh
git clone https://github.com/adammedford/replay-lock stillholds
cd stillholds && npm ci && npm run build && npm pack
```

In a project that uses Vitest:

```sh
npm install --save-dev /path/to/stillholds/stillholds-0.1.0.tgz
```

**1. Add the plugin** to `vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config";
import { stillholds } from "stillholds/vite";

export default defineConfig({ plugins: [stillholds()] });
```

**2. Mark a function** that your tests already call:

```ts
/** @stillholds capture */
export function shippingFor(subtotal: number, country: string): number {
  if (country !== "US") return 2500;
  return subtotal >= 5000 ? 0 : 799;
}
```

**3. Record, review, verify:**

```sh
npx stillholds record -- vitest run   # watch the calls your tests make
npx stillholds review                 # accept or reject each result
npx stillholds verify                 # replay the accepted ones
```

**4. Change `>=` to `>`** and run `verify` again. If your tests called `shippingFor(5000, "US")`, it exits `1`:

```text
OUTPUT_MISMATCH src/shipping.ts#shippingFor: $: expected 0; received 799
```

Commit `.stillholds/cases/` and run `verify` [in CI](docs/ci.md).

## When to use it

**Good fit:** functions that compute something from their arguments, in code you're about to refactor, upgrade or hand to an agent.

**Poor fit:** code whose value is its side effects, UI rendering, or anything that needs production data. Most functions in a real application aren't eligible today; see [Evidence](#evidence).

StillHolds' static analysis and runtime checks can classify a supported callable as **likely-safe**. That classification is a conservative eligibility judgment, not proof of purity, determinism, or correctness. Keep intentional unit and integration tests for the behavior your application is meant to have.

## Evidence

Measured on pinned revisions of public applications, limits included:

| Application | Result |
|---|---|
| [Epic Stack](docs/pilots/human-review-2026-10-01.md) | Five cases accepted and replayed offline. `verify` caught five of ten seeded logic changes. |
| [Epic Stack eligibility](docs/pilots/analyzer-precision-2026-10-01.md) | 20 eligible callables per environment, and none of the 11 functions we most wanted. |
| [Homer](docs/pilots/real-app-2026-09.md) | Blocked. Its code is mostly Vue single-file components, which aren't supported. |

One person reviewed the five Epic Stack cases in 106 seconds in total. [All pilots](docs/pilots/README.md), including the failures, are in the repository.

## Status

> [!WARNING]
> **Pre-release.** StillHolds runs only on Node 22, isn't published to npm, and may change its case format without a migration. It was called ReplayLock until December 2026.

There are two ways to record. Both use the same review and verify steps.

| | [Vitest](#supported-v1-environment) | [Development server](#development-recording) |
|---|---|---|
| **Records** | Calls your tests make | Calls made while you use the app |
| **Functions** | Exported ones you mark | Supported ones, found automatically |
| **Runs in** | Node | Node and the browser |

## Development recording

For a Vite development server, install the plugin in `vite.config.ts`:

```ts
import { defineConfig } from "vite";
import { stillholds } from "stillholds/vite";

export default defineConfig({ plugins: [stillholds({ dev: true })] });
```

```sh
stillholds record -- npm run dev
# Or attach to an already running server with that plugin:
stillholds record --attach http://localhost:5173/
# Use the application, then Ctrl-C to stop and drain the recording.
stillholds review
stillholds verify
```

Development mode automatically selects supported exported, private, and stateless named nested functions. Each call records its arguments, completion, and supported external reads: randomness, clocks, GET/HEAD fetches, file reads, and individually enabled environment variables. A fresh random draw still occurs during every live invocation; replay supplies that invocation's recorded draw. Identical arguments with different external inputs produce distinct V2 cases.

Vite browser and Vite-managed Node execution are supported. Browser verification uses optional Playwright Chromium (`npx playwright install chromium`); Node-only cases need no browser installation. Development instrumentation is inactive in production builds. Existing annotated Vitest capture and V1 cases remain supported.

See [Development recording](docs/development-recording.md) for configuration, supported reads, recovery, private callable limits, and the browser value contract.

Development capture now supports bounded retention and value-free session reports. Use `stillholds scan --dev --json` to inspect eligibility and source explanations, then `stillholds report --session <id> --json` to inspect invocation counts, exclusions and sampling. See [development recording](docs/development-recording.md), [performance/conformance](docs/performance.md), and the [public pilots](docs/pilots/README.md).

## Supported V1 environment

V1 is intentionally narrow: Node 22 with Vite and Vitest, directly exported named function declarations or exported const functions/arrows — synchronous or `async`, but never a generator or async generator — and local development or test workloads. Browser, production, customer-data, raw Node-loader, worker, VM-realm, and non-Vitest integrations are outside the V1 compatibility boundary. Browser code is supported through [development recording](#development-recording) instead.

Register StillHolds' Vite plugin in the configuration used by Vitest:

```ts
// vitest.config.ts
import { defineConfig } from "vitest/config";
import { stillholds } from "stillholds/vite";

export default defineConfig({ plugins: [stillholds()] });
```

## Source directives

Put StillHolds directives in the JSDoc for a supported exported callable:

```ts
/** @stillholds capture */
export function total(left: number, right: number): number {
  return left + right;
}

/**
 * @stillholds capture
 * @stillholds assume-pure reviewed deterministic wrapper
 */
export const normalizedTotal = (values: number[]) => normalize(values).reduce((a, b) => a + b, 0);

/** @stillholds exclude reads the system clock */
export function currentLabel(): string {
  return new Date().toISOString();
}
```

- `@stillholds capture` selects a callable for recording and verification.
- `@stillholds assume-pure <nonempty reason>` records a human-reviewed assumption for unknown evidence. It cannot override known refuting evidence and becomes stale when its evidence fingerprint changes.
- `@stillholds exclude <nonempty reason>` prevents capture. Effects from an excluded callee still propagate to callers.

Malformed directives and empty reasons fail closed.

## Record, review, verify

Three commands do the work. Two more, [`scan`](#scan) and `report`, only tell you things.

```text
stillholds record -- vitest run
stillholds review
stillholds verify
```

`record` first scans project source and applies the same directive, call-graph, and assumption-fingerprint analysis used by Vite instrumentation. It does not launch the wrapped command when there is no capture target, every requested target is blocked, project/session setup fails, or adapter configuration is invalid. With at least one eligible target, it runs the command after `--` and observes eligible calls naturally; StillHolds never calls a target merely to manufacture an observation. Blocked targets make requested coverage partial while independent eligible targets still run and can produce safe candidates. A successful plugin handshake with no invocation is a valid zero-candidate recording, but a missing handshake fails with `PLUGIN_NOT_ACTIVE`.

`review` displays each pending candidate's callable, arguments, return or throw completion, eligibility evidence, provenance, and occurrence count. Accept, reject, or skip each candidate explicitly. Acceptance writes a deterministic case; later behavior is an explicit old/new replacement decision, never an automatic expected-value update. A fourth answer, `af` (accept remaining in this file), still prints every subsequent same-module candidate's full review output before accepting it — a keystroke-saving convenience over the same per-candidate atomic write, never a way to accept a candidate without seeing it.

`verify` parses and preflights the complete accepted set before any target runs, then invokes each target in a disposable fresh Vitest process and compares the exact canonical completion. A return/throw change, error change, or structural value change is a regression. Verification does not generate one source test per case.

### Comparison modes

<details>
<summary>Exact by default, with a tolerance you grant to one number at a time</summary>

Every case compares with exact equality by default. During `review`, a fifth answer, `t` (accept with numeric tolerance), lets a reviewer name **individual number leaves** of the completion that may drift and give each one its own epsilon. It persists `comparison: { kind: "tolerance", leaves: [{ path, epsilon }] }` instead of the default `comparison: "exact"` — an explicit, per-case, review-time decision; `record` never produces a tolerant case on its own.

A `path` addresses one number leaf inside the completion value: each step is a record key (string) or an array index (number), and an empty path is the completion value itself. Review lists the available leaves and pre-selects the ones that actually changed, so the shortest answer loosens only what drifted.

Tolerance never applies to anything the reviewer did not name. Every other number leaf, and every string, boolean, null, array length, record key, error name/message, and adapted-value identity, still requires exact equality. Adapted payloads are always exact: an adapted value's equality is defined by its adapter, whose round trip is already byte-identical.

Naming the leaf is what makes this sound. A single epsilon shared across a whole completion is unsafe in both directions — one sized for a large field silently admits real changes in small siblings, and one sized for a small field is meaningless for large ones. The superseded `{ kind: "tolerance", epsilon }` form is still accepted and migrated automatically when the completion has exactly one number leaf, because there the two are provably the same comparator; with more than one leaf the reviewer's intent cannot be recovered and the case is rejected with `CASE_SCHEMA_UNSUPPORTED` so it can be re-reviewed. Accepted `"exact"` cases are untouched and need no migration.

</details>

## Scan

```text
stillholds scan
```

`scan` reports capture eligibility for every directly exported function across the project, whether or not it already carries a `@stillholds` directive, using the same source-policy and call-graph analysis `record`'s preflight runs. It launches no Vitest process, requires no Vite configuration, writes nothing under `.stillholds/`, and always exits `0`: it is a report, not a gate. Each line names the export's status — `SCAN_ELIGIBLE`, `SCAN_NEEDS_REVIEW` (unknown effects, no retained assumption), `SCAN_INELIGIBLE` (refuted, with the leading reason code), `SCAN_UNSUPPORTED_SHAPE`, or `SCAN_EXCLUDED` — followed by a project-wide summary count. Use it before wiring the Vite plugin into Vitest at all, to see how much of a codebase is worth annotating.

### Supported captured values

<details>
<summary>What can be recorded, and what is blocked instead of approximated</summary>

Arguments and completions must fit StillHolds' built-in canonical model: `null`,
booleans, finite numbers, strings, dense arrays, and ordinary plain records, plus any
class covered by a registered [Value Adapter](docs/value-adapters.md). Everything else
is blocked as `UNSUPPORTED_VALUE` rather than approximated, including `undefined`
(so a `void` return is never captured), `NaN`, negative zero, cyclic or repeated
references, proxies, and sparse arrays.

A thrown value may additionally be one of the standard error types, compared by exact
name and message. An `AggregateError` is supported only when its `errors` list is
empty: nested error content is never encoded, so accepting a populated aggregate would
make two aggregates with entirely different causes compare equal and hide a real change
from `verify`.

</details>

## Artifacts and privacy

Pending candidates live under `.stillholds/observations/pending/`; blocked reports and session data remain under `.stillholds/observations/`. They are ignored by Git, written with owner-only permissions where supported, and may be incomplete after interrupted recording. Accepted cases are deterministic, versioned JSON under `.stillholds/cases/*.json`; they contain the locator, canonical arguments and completion, exact comparison contract, eligibility evidence, source and lockfile provenance, and runtime profile, but not timestamps, commands, environment variables, worker IDs, or occurrence counts. Verification and adapter-validation scratch data under `.stillholds/verify/`, `.stillholds/validate/`, and `.stillholds/catalog/` is ephemeral and ignored.

Record **only development or test workloads** with synthetic or otherwise non-sensitive values. Privacy checks are defense in depth, not a guarantee. A human must inspect every displayed argument, completion, adapter payload, and accepted artifact before committing it. Never record production or customer data. StillHolds does not upload source, captured values, cases, or pilot metrics and introduces no telemetry.

## Exit codes

- `0`: the requested StillHolds operation succeeded. Observation-scoped blocks can coexist with a clean successful recording when requested coverage remains complete.
- `1`: one or more accepted cases failed behavioral verification, including an output/completion mismatch or an actual completion that cannot be safely adapted.
- `2`: usage, policy, analysis, instrumentation, schema, storage, configuration, or replay infrastructure failed. Partial requested coverage also fails with `2` when the wrapped command otherwise succeeds.

For `record`, a nonzero wrapped-command status remains the process status; StillHolds diagnostics are still reported. StillHolds uses `2` only when the wrapped command itself succeeded.

See [Gating CI on stillholds verify](docs/ci.md) for a copy-pasteable GitHub Actions example that routes on this contract.

## Stable diagnostics

<details>
<summary>Every diagnostic code, for routing in CI</summary>

Stable uppercase diagnostic codes are the machine-routable part of terminal reporting; explanatory wording may evolve. When StillHolds has a more specific implementation reason, it reports the public code first and retains the granular reason after it (for example, `REPLAY_SAFETY_REGRESSION EFFECT_REFUTED`). CI should route on the first code and may display the reason for diagnosis.

- Source and eligibility: `NO_CAPTURE_TARGET`, `NO_ELIGIBLE_TARGET`, `PROJECT_ANALYSIS_FAILED`, `INVALID_POLICY`, `UNSUPPORTED_CALLABLE`, `UNKNOWN_EFFECT`, `KNOWN_EFFECT` (record preflight), `EFFECT_REFUTED` (accepted-case verification), `ASSERTION_CONFLICT`, `STALE_ASSERTION`, `CAPTURE_POLICY_CHANGED`, `MISSING_ASSUMPTION`.
- Activation and sessions: `SESSION_SETUP_FAILED`, `PLUGIN_NOT_ACTIVE`, `SESSION_PARTIAL`, `INCOMPLETE_OBSERVATION`.
- Observation safety: `MUTATED_INPUT`, `SENSITIVE_VALUE`, `UNSUPPORTED_VALUE`, `OVERSIZED_OBSERVATION`, `PENDING_LIMIT`, `PROJECT_LIMIT`, `OBSERVED_NONDETERMINISM`.
- Accepted-case replay: `CASE_SCHEMA_UNSUPPORTED`, `ORPHANED_CALLABLE`, `COMPLETION_KIND_MISMATCH`, `OUTPUT_MISMATCH`.
- Public replay and storage routing: `REPLAY_SAFETY_REGRESSION` identifies an accepted case that is no longer safe to invoke and retains reasons such as `CAPTURE_POLICY_CHANGED`, `UNSUPPORTED_CALLABLE`, `EFFECT_REFUTED`, `MISSING_ASSUMPTION`, or `STALE_ASSERTION`; `STORE_WRITE_FAILED` identifies an atomic pending-session or accepted-case write that could not be completed and retains the failed write stage.
- Public Value Adapter routing: `VALUE_ADAPTER_INVALID`, `VALUE_ADAPTER_ID_CONFLICT`, `VALUE_ADAPTER_PROTOTYPE_CONFLICT`, `VALUE_ADAPTER_SERIALIZE_FAILED`, `VALUE_ADAPTER_PAYLOAD_UNSUPPORTED`, `VALUE_ADAPTER_MISSING`, `VALUE_ADAPTER_DESERIALIZE_FAILED`, `VALUE_ADAPTER_DESERIALIZE_TYPE_MISMATCH`, `VALUE_ADAPTER_VERSION_MISMATCH`, `VALUE_ADAPTER_VALIDATION_TIMEOUT`, and `VALUE_ADAPTER_ROUNDTRIP_MISMATCH`.
- Public Trusted Package routing: `TRUSTED_PACKAGE_INVALID` retains `TRUSTED_PACKAGE_CONFIG_LOAD_FAILED`, `TRUSTED_PACKAGE_REGISTRY_FAILED`, or `TRUSTED_PACKAGE_VALIDATION_TIMEOUT`, and a registry failure retains the granular cause: `TRUSTED_PACKAGE_DEFINITION_INVALID`, `TRUSTED_PACKAGE_ID_DUPLICATE`, or `TRUSTED_PACKAGE_VERSION_RANGE_INVALID`. `TRUSTED_PACKAGE_CALL` is the evidence code a catalogued call contributes; it is never an error.

Adapter diagnostics likewise retain the existing granular cause. For example, invalid definitions may retain `VALUE_ADAPTER_DEFINITION_INVALID`, `VALUE_ADAPTER_ID_INVALID`, `VALUE_ADAPTER_VERSION_INVALID`, `VALUE_ADAPTER_TOKEN_INVALID`, or `VALUE_ADAPTER_BUILTIN_PROTOTYPE`; conflicts retain `VALUE_ADAPTER_ID_DUPLICATE` or `VALUE_ADAPTER_PROTOTYPE_DUPLICATE`; and reconstruction type failures retain `VALUE_ADAPTER_PROTOTYPE_MISMATCH`. A serializer payload outside the built-in canonical model reports `VALUE_ADAPTER_PAYLOAD_UNSUPPORTED`; an unadapted runtime class remains the ordinary `UNSUPPORTED_VALUE`. A persisted adapted node distinguishes an absent registered ID (`VALUE_ADAPTER_MISSING`) from the same ID at the wrong version (`VALUE_ADAPTER_VERSION_MISMATCH`).

`INSTRUMENTATION_UNSUPPORTED` is reserved for a future environment in which the requested integration is recognized but cannot be instrumented. No current V1 path emits it: unsupported target shapes use `UNSUPPORTED_CALLABLE`, and a missing Vite handshake uses `PLUGIN_NOT_ACTIVE`.

Diagnostics never intentionally include blocked captured content. See [Troubleshooting](docs/troubleshooting.md) for recovery steps, [Value Adapters](docs/value-adapters.md) for domain classes, and [Trusted Packages](docs/trusted-packages.md) for the package trust catalog.

</details>

## Project configuration

Projects needing class or domain values can add `stillholds.config.ts` (also `.mts`, `.js`, `.mjs`, `.cts`, or `.cjs`):

```ts
import { defineStillHolds } from "stillholds";
import { moneyAdapter } from "./src/money.stillholds.js";

export default defineStillHolds({ valueAdapters: [moneyAdapter] });
```

Adapter modules are development-only trust boundaries and must load through the recording module graph without initialization effects. Registration changes encodability only; it never overrides purity or effect evidence.

## Trusted packages

<details>
<summary>Vouch for specific package exports</summary>

A call into a package import (`import { get } from "lodash"`) contributes unknown `PACKAGE_CALL` evidence by default; StillHolds ships no built-in opinion about which npm packages are pure. A project can declare a trusted-package catalog naming specific package exports it vouches for, each bound to a semver range checked against the version resolved from the project's lockfile:

```ts
import { defineStillHolds } from "stillholds";

export default defineStillHolds({
  trustedPackages: [
    { package: "lodash", exports: [{ export: "get", versions: "^4.17.0" }] },
  ],
});
```

A catalogued match contributes `TRUSTED_PACKAGE_CALL` evidence, visible in `review` output and persisted in the accepted case, instead of falling through to unknown evidence. A version bump outside the declared range, or removal of the catalog entry, reverts the call to unknown and fails `verify` closed. See [Trusted Packages](docs/trusted-packages.md) for the full scope, the `unpinned` escape hatch, and the current npm-only version-resolution limitation.

Before broader adoption, use the telemetry-free [manual pilot checklist](docs/pilot-checklist.md). Record measures locally, discuss false-safe findings explicitly, and expand scope only from observed blockers.

</details>

## Contributing and security

See [Contributing](CONTRIBUTING.md) for the development toolchain, verification commands, and pull-request workflow. Report vulnerabilities through the private channel described in the [security policy](SECURITY.md), not a public issue.

StillHolds is [MIT licensed](LICENSE). The package remains private to prevent npm publication; source availability is not an npm release.
