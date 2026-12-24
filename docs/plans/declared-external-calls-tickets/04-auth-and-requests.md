# 04: Capture authenticated request handling without recording sessions

## Parent

[declared-external-calls.md](../declared-external-calls.md)

## What to build

Extend capture to callables that receive a `Request`, without writing cookies to case files. Epic targets:
- the user-search loader;
- the login and logout loaders;
- `useOptionalUser` and `useUser`.

`requireUserId` and `requireAnonymous` are recorded as blocked: `getUserId` is declared in their own module, and that module's startup code would run at replay. See the [eligibility measurement](../../pilots/epic-auth-eligibility-2026-12-23.md).

Add to the pilot journey: a seeded-user login and logout, `/login` signed out and signed in, a direct visit to `/logout`, and searches with a match, no match and an empty term.

The targets need these capabilities:
- **Minimal `Request` values.** Record URL and method only. Reading anything else is refused by analysis where it can see the read. Otherwise the replayed `Request` throws a named error, which fails verification even if the code catches it. A URL is blocked under the same rules as a redirect URL.
- **Argument references.** A `Request` from the callable's own arguments passed to a declared call, at any depth, is recorded as a reference such as `$0.request`. A frame whose arguments do not hold that `Request` is blocked, with its callers; frames inside it keep their recordings.
- **Result references.** In `declaredA(declaredB(x))`, with `declaredB` synchronous, the inner result is recorded as a reference to its call. The case does not contain the value.
- **`Response` results.** A declared call may return or throw a `Response` that has no body.
- **Undeclared arguments** (added during the pilot, confirmed on 2026-12-24). A function that declares no parameters records nothing of a plain object passed to it. Without this the logout loader is blocked by the loader arguments it ignores.
- **Browser startup reads of `process`** (added during the pilot). The new declarations made browser functions of `root.tsx` and `login.tsx` eligible, but replay loads those files' server modules, which read `process.env` and throw in a browser. Analysis now refuses these functions.

Epic's configuration adds exactly these declarations:
- `react-router#redirect`
- `react-router#useRouteLoaderData`
- `@prisma/client/sql#searchUsers`
- `#app/utils/auth.server.ts#requireAnonymous`
- `#app/routes/_auth/login.server.ts#handleNewSession` (only keeps a module from loading)
- `@paralleldrive/cuid2#createId` (only keeps a module from loading)

Deferred until a reachable target needs them: request body reads, headers read by literal name, and an adapter for react-router's `DataWithResponseInit`.

## Acceptance criteria

- [x] Report-only measurement lists which targets become eligible before runtime work. Any target needing an unlisted capability is recorded as blocked, not forced.
- [x] Captured targets produce accepted cases that verify offline.
- [x] No case file, pending or accepted, contains a session cookie value from the journey, raw or URL-decoded, or a `cookie`, `set-cookie` or `authorization` field. At least one accepted case comes from a request that carried the session cookie. The report records counts only, never values.
- [x] Mutants are detected:
  - changing the search term passed to the query;
  - inverting the empty-search check;
  - deleting the login loader's `requireAnonymous` call;
  - changing the logout loader's redirect target;
  - inverting the `isUser` check in `useOptionalUser`.

  A behavior-preserving edit of the search loader passes.
- [x] Fixtures cover:
  - an unlisted header read and a cookie read, both refused by analysis;
  - an unrecorded `Request` read that only replay can see;
  - a request passed by reference to a declared call, directly and nested;
  - a `Request` the callable built itself, and an outer caller whose arguments do not hold it;
  - a request URL carrying a secret parameter;
  - a declared `Response` without a body, returned and thrown; one with a body; one with `Set-Cookie`;
  - a result reference, and a result used any other way;
  - browser code that reads `process` while loading, and the exempt forms.
- [x] Four browser latency runs on an idle machine, at least three within budget, with the root loader data recorded by `useOptionalUser`. If this fails, remove `useRouteLoaderData` and the `useOptionalUser` mutant, record the finding, and finish the Node targets.

  Accepted by the user on 2026-12-24 as an exception, not as a clear pass. The first four runs failed, and a run without the declaration failed too, so it stays. After a faster analysis three of four passed, on a machine that was in light use, not idle. [#137](https://github.com/adammedford/replay-lock/issues/137) covers a steadier measurement. See the [evidence](../../pilots/epic-auth-2026-12-24.md#browser-latency).
- [x] The full gate passes.
- [x] Work stops for user review. The report lists what stayed blocked and why.

## Blocked by

- [03](03-node-tracer-profile-loader.md)
