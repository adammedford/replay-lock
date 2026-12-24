# Eligibility of Epic Stack's authentication targets (2026-12-23)

Report-only measurement for [#109](https://github.com/adammedford/replay-lock/issues/109), taken before any runtime work, on ReplayLock `9944ba3` and Epic Stack at `8473afd`. "Eligible" means analysis accepts the callable. It does not mean that its calls can be recorded: `Request` arguments, argument references and the `TypedSql` adapter are not built yet.

All rows start from the [#108 configuration](epic-loader-2026-12-23.md) (26 eligible callables per realm).

| Target | Extra declarations | Eligible | Still missing |
|---|---|---|---|
| `useOptionalUser`, `useUser` | `react-router#useRouteLoaderData` | yes | nothing; both record today |
| User-search loader | `redirect`, `@prisma/client/sql#searchUsers` | yes | `Request`, `TypedSql`; `Response` results for its redirect |
| Logout loader | `redirect`, `@paralleldrive/cuid2#createId` | yes | `Response` results |
| Login loader | `createId`, `auth.server.ts#requireAnonymous`, `#login`, `login.server.ts#handleNewSession`, `honeypot.server.ts#checkHoneypot` (measured with `redirect` and `auth.server.ts#logout` also declared) | yes | `Request` references |
| `requireUserId`, `requireAnonymous` | none is enough | no | see below |

`redirect` is `react-router#redirect`.

## Why `requireUserId` and `requireAnonymous` stay blocked

1. **Startup code.** `auth.server.ts:23` loops over the login providers and calls each one's `getAuthStrategy()` when the module loads. Replay imports the module, so that code would run. No declaration removes it.
2. **Calls within a module.** Declared calls are recognized through imports. `getUserId` is declared in the same file as its callers, so declaring it changes nothing for them.
3. **`Response` results.** Both throw `redirect(...)`. A declared call that returns a `Response` is blocked with `UNSUPPORTED_VALUE`; this was confirmed with the runtime alone.

These were separated by analyzing edited copies of `auth.server.ts` in memory. The edits are diagnostics, not a proposed configuration:

| Edited copy, with `createId` and `getUserId` declared | Both eligible |
|---|---|
| `getUserId` moved to another file | no, startup code remains |
| `getUserId` moved and the loop removed | yes |

`redirect` cannot be trusted instead of declared. It can change its argument, its package has effects at startup, and one of the package's files loads modules by a name that analysis cannot determine.

## Root loader data

The application was recorded on the home page logged out, through the login form, and on the home page logged in, with `useRouteLoaderData` declared.

| Callable | Browser observations | Node observations | Blocked |
|---|---|---|---|
| `useOptionalUser` | 12 | 5 | 0 |
| `useUser` | 3 | 1 | 0 |

- An observation of `useOptionalUser` is about 1.7 KB in the logged-out samples that were inspected. The matching observations that were inspected contained no `cookie` or `authorization` text.
- Each records the whole root loader result, including the public `ENV` object with its `SENTRY_DSN`, and an encrypted honeypot timestamp.
- Submitting the login form blocked 12 `useIsPending` recordings with `SENSITIVE_VALUE`.
- Browser latency was not measured.
