# Epic Stack's database-backed profile loader (2026-12-23)

Evidence for [#108](https://github.com/adammedford/replay-lock/issues/108), part of the [declared external calls spec](../plans/declared-external-calls.md). The target is `app/routes/users/$username/index.tsx#loader`, which reads a user through Prisma, throws a 404 `Response` when there is none, and formats a date for the server's locale. Evidence: [epic-loader-2026-12-23.json](epic-loader-2026-12-23.json), schema 4, checked by `test/acceptance/dev-pilots.test.mjs`.

- `replaylock-0.1.0.tgz`, SHA-256 `2aeb6926f033a56cc77c9342d117c6fbb172070826646462f8483975197dbba5`, built from `9d88747`
- Epic Stack at `8473afd`, Node 22.19.0, macOS arm64, six workflows, scripted review

## Eligibility

| Configuration | Eligible, each realm | Loader |
|---|---|---|
| The two router hooks of #107 | 21 | no |
| Plus `prisma`, trusting `invariantResponse` (the ticket's configuration) | 21 | no |
| Plus `@sentry/react-router#captureException` | 26 | yes |
| The same, trusting only versions `^2.0.0` (1.0.0 is installed) | 24 | no |

The ticket's configuration is not enough. The loader's module imports `error-boundary.tsx`, which imports the Sentry SDK, whose initialization has global effects. Declaring the one name imported from it removes the blocker.

No callable was lost. The five gained are this route's `loader` and `meta`, the notes layout's `loader`, and the `loader` and `action` of the catch-all route.

## Result

The session recorded 69 observations and 30 candidates. The scripted reviewer accepted 19, and all 19 replayed and survived a comment-only edit. The SQLite file was deleted before replay and was still absent after the loader edits, and `db.server.ts` was replaced by a module that throws, so neither was used.

| Loader case | Recorded inputs | Completion |
|---|---|---|
| `kody` | One `findFirst` call and its row, one `toLocaleDateString` read | The user and the formatted date |
| `replaylock-no-user` | One `findFirst` call returning `null` | A thrown `Response`: 404, `User not found` |

| Edit of the loader | Result |
|---|---|
| `where: { username }` becomes `where: { id }` | `EFFECT_TRACE_MISMATCH` |
| 404 check removed | `OUTPUT_MISMATCH` |
| `user` dropped from the result | `OUTPUT_MISMATCH` |
| Date moved to a local, fields reordered | passes |

All 3 seeded loader mutants were detected, and 25 of 35 across all callables.

## What an earlier run found

The first complete recording broke the application: the missing profile answered 500. A rewritten call began with a parenthesis, which joined it to the previous line in code written without semicolons. The defect was already in `main`. Rewritten calls now start with an identifier.

## Limits

- The notes layout's loader is eligible and was visited, but has no case. One of Kody's seeded notes is titled "Basic Koala Facts", which the privacy check reads as a `Basic` credential (`SENSITIVE_VALUE`). The report does not keep block codes; this was confirmed by encoding the seeded titles directly.
- Case files contain the database row. Names, email addresses, and other personal data are not detected; use synthetic data.
- Rejected queries are recorded only for built-in error types. Prisma's own error classes need a Value Adapter.
- Browser latency was not measured again after the rewritten call shape changed.
