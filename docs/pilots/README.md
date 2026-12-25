# Public development-capture pilots

For #105's outstanding participant session, use the [human review timing workflow](human-review.md). It prepares case-linked evidence separately from scripted pilot reports; no timing or ceiling is inferred automatically.

Issue [#64](https://github.com/adammedford/replay-lock/issues/64) uses two pinned public applications. Homer is the browser pilot at `daa017dfe1ea8d0875697aede091319b6134bb4b`; Epic Stack is the SSR pilot at `8473afd804b66dba6a23f317908dc35d1535e90d`. [Baseline evidence](baseline.json) and [final evidence](final.json) contain commands, exit statuses, timings, source and lockfile digests, package versions, counts and blocker categories. A report validator checks that claimed outcomes agree with command evidence. A validated report can describe a blocked pilot; it does not imply a successful capture journey.

```sh
npm run pilot:dev -- --phase baseline --tarball /path/to/baseline.tgz --output docs/pilots/baseline.json
npm run pilot:dev -- --phase final --tarball /path/to/final.tgz --output docs/pilots/final.json
npm run pilot:dev -- --validate docs/pilots/final.json
```

The runner uses disposable checkouts, verifies each commit, installs with the declared package manager and frozen lockfile, and installs the packed library into an isolated consumer. Application package and lockfile bytes must remain unchanged. An optional `--source-cache <directory>` can supply existing `homer` and `epic-stack` Git clones; the required pinned commit is still verified. `--pilot homer` or `--pilot epic-stack` runs one application for diagnosis; complete evidence requires both. Downloads and local browser/server execution require their normal host permissions.

The existing application config is wrapped locally to add `replaylock({ dev: true })`, preserving the original config's relative imports. Capture uses the app's existing `npm run dev`. Workloads target bundled Homer service filtering/local dummy data and Epic Stack's seeded search/profile/notes routes. Browser workload requests are restricted to loopback; no private application or live account data is part of these pilots. A successful workload must produce candidates, explicitly script review of synthetic cases, replay offline, survive a comment-only source edit and detect a seeded return-value regression. Human review duration is `null`: no human timing was measured.

Report schema 2 adds a mutation stage after the seeded regression. For each accepted callable the runner generates bounded logic mutants (`generateLogicMutants` in `scripts/pilot-dev-edit.mjs`): each flipped comparison or logical operator, swapped conditional branches, and changed string or numeric literals, at most twelve per callable in source order. Each mutant is applied alone to otherwise pristine source, `verify` runs offline, and the source is restored. A mutant is detected when verify exits 1 with a mismatch diagnostic; a survivor is a verify exit 0. Any other outcome fails the stage. The evidence lists every mutant with its command, so `detected / total` per callable rests on observed exits, and a callable without mutable logic is listed with zero generated mutants rather than as a pass. Version 1 evidence still validates unchanged.

Report schema 3 covers [declared external calls](../development-recording.md#declared-external-calls). The Epic pilot declares `react-router#useFormAction` and `react-router#useNavigation` in a generated `replaylock.config.mjs`, and a new workflow submits the home page's search form and holds its data request until the pending status shows. `externals` lists each accepted case that depends on a declaration, whether it was recorded during a form navigation, and whether it is a pass-through; a passing pilot needs a pending case. Mutants of kind `argument` add an argument to a declared call and must fail as a trace mismatch.

Report schema 4 covers the database-backed profile loader. The Epic pilot also declares `prisma` and `@sentry/react-router#captureException`, trusts `invariantResponse`, and visits a missing profile. The second declaration is needed because the loader's module imports the Sentry SDK, whose initialization has global effects. Before offline replay the runner deletes the SQLite file and replaces `db.server.ts` with a module that throws, and both stay that way for every later stage. The `loaderEdits` stage then verifies the loader's own cases against four pinned edits (`LOADER_EDITS` in `scripts/pilot-dev-edit.mjs`): a changed query must fail as a trace mismatch, a removed 404 check and a dropped field as output mismatches, and a refactor must pass. A passing pilot needs one returned and one thrown 404 case. Version 1 to 3 evidence still validates unchanged.

Report schema 5 covers authenticated requests. The Epic pilot adds six declarations, logs the seeded user in and out, and visits `/login` with and without a session. Before review it searches every file ReplayLock wrote for the session cookie's value, raw and decoded, and for cookie or authorization fields; the report keeps only the counts. The callables its pinned edits target may keep up to six cases per realm instead of two.

Every case is verified in its own process, so from schema 3 the scripted review accepts at most two cases per callable and realm (`reviewLimit`) and skips the rest, and each mutant re-verifies only its own callable's cases. Accepted counts are therefore not comparable with earlier schemas. Version 1 and 2 evidence still validates unchanged.

A missing prerequisite, unsupported host/configuration, exclusion or workflow failure stops that pilot with a measured blocker. The runner preserves the evidence rather than upgrading the application's dependencies or weakening capture safety to make it pass. Unsupported syntax and host integration remain follow-up work. Controlled acceptance fixtures separately require successful Node/browser record, review, offline verify and regression detection; blocked public pilots do not replace that coverage.

The paired [performance evidence](performance.json) and its methodology are described in [performance.md](../performance.md). Timing budgets are explicitly invoked; they are not part of ordinary correctness CI.

The adoption follow-up has [paired browser latency evidence](browser-latency.md) and a [proposed explicit budget](browser-latency-budget.json). The [BMI application journey](bmi-journey.md) retains an unattended recording and review/replay/regression evidence, including its partial-capture limits.

The [development responsiveness follow-up](responsiveness.md) retains a fresh baseline, failed intermediate evidence, CPU profiles and a passing five-pair final measurement against the ceilings adopted in #72.

The [2026-09-23 real-application pilots](real-app-2026-09.md) record Epic Stack completing the whole journey, and BMI retaining a third case.

The [2026-09-27 Epic mutation run](epic-mutation-2026-09-27.md) is the first schema 2 evidence: it scores each accepted callable against seeded logic mutants and records what the current cases protect.

The [2026-12-23 declared external calls run](epic-external-2026-12-23.md) is the first schema 3 evidence: `useIsPending` recorded during a form navigation, its mutants, recording frequency and browser latency.

The [2026-12-23 profile loader run](epic-loader-2026-12-23.md) is the first schema 4 evidence: Epic's Prisma-backed profile loader, replayed with its database deleted.

The [2026-12-23 authentication measurement](epic-auth-eligibility-2026-12-23.md) is report-only: which authenticated Epic callables declarations can make eligible, and what still blocks the rest.

The [2026-12-24 authentication run](epic-auth-2026-12-24.md) is the first schema 5 evidence: authenticated loaders and hooks captured without the session cookie, and browser latency before and after a faster analysis.

The [visible-edit latency correction](edit-latency-2026-12-24.md) explains why visible-edit values in earlier browser reports are unreliable, and measures the current build again.

The [issue #64 acceptance audit](issue-64-acceptance-audit.md) maps its delivered requirements to executable checks and preserved evidence, and distinguishes closure from the outstanding human-review gate in #105.
