# Declared external calls on Epic Stack (2026-12-23)

Evidence for [#107](https://github.com/adammedford/replay-lock/issues/107), the go/no-go ticket of the [declared external calls spec](../plans/declared-external-calls.md). The pinned pilot declares `react-router#useFormAction` and `react-router#useNavigation` and records `useIsPending` from `app/utils/misc.tsx`. Evidence: [epic-external-2026-12-23.json](epic-external-2026-12-23.json), schema 3, checked by `test/acceptance/dev-pilots.test.mjs`.

- `replaylock-0.1.0.tgz`, SHA-256 `e00b6a78ffb4b7109efc380799166e17652831ee0d26cd9a2a01996a553f2568`, built from `0e3e4da`
- Epic Stack at `8473afd`, Node 22.19.0, macOS arm64, five workflows, scripted review

Three things changed after the run. The report validator accepted only `TRACE_MISMATCH` for argument mutants, while the CLI prints `EFFECT_TRACE_MISMATCH`; the validator was corrected and the report was not edited. Later, `046ea63` made analysis faster; its targets and diagnostics for this workspace are byte-identical to the previous commit's. Later fixes stopped project code from being taken for a declared external when names meet through `export *` or a nested package's `#` import; analysis of this workspace is again byte-identical.

## Result

Declaring the two hooks makes `useIsPending` eligible in both realms (21 eligible callables instead of 20). The session recorded 94 observations and 34 candidates; the scripted reviewer accepted at most two per callable and realm, 14 in all. All 14 replayed offline and survived a comment-only edit. None is a pass-through (0 of 4 cases with declared calls).

| `useIsPending` case | Recorded | Completion | What it protects |
|---|---|---|---|
| Browser, search form submitted | navigation `loading`, form action `/users`, method `GET`, `FormData` `search=kody` | `true` | The non-idle check, the action match and the method match |
| Browser, idle | navigation `idle` | `false` | The hooks called and their arguments |
| Node, idle, on `/` | navigation `idle` | `false` | The same |
| Node, idle, on `/users?search=kody` | navigation `idle` | `false` | The same |

## Mutants

8 of 12 `useIsPending` mutants were detected. The pending case alone detected all six that changed a result; the idle cases detected only the two argument mutants.

| Mutant | Line | Detected | By |
|---|---|---|---|
| Argument added to `useFormAction()` | 155 | `EFFECT_TRACE_MISMATCH` | all four |
| Argument added to `useNavigation()` | 156 | `EFFECT_TRACE_MISMATCH` | all four |
| Conditional branches swapped | 158 | `OUTPUT_MISMATCH` | pending |
| `state === 'non-idle'` flipped | 158 | `OUTPUT_MISMATCH` | pending |
| `'non-idle'` changed | 158 | `OUTPUT_MISMATCH` | pending |
| `navigation.state !== 'idle'` flipped | 159 | `OUTPUT_MISMATCH` | pending |
| `navigation.formAction ===` flipped | 163 | `OUTPUT_MISMATCH` | pending |
| `navigation.formMethod ===` flipped | 164 | `OUTPUT_MISMATCH` | pending |
| `'idle'` changed | 159 | survived | |
| `navigation.state === state` flipped | 160 | survived | |
| First `&&` changed to `\|\|` | 162 | survived | |
| Second `&&` changed to `\|\|` | 163 | survived | |

The survivors are gaps in the workload, not in replay:

- The `'idle'` and `&&` mutants need a case where only some conditions hold, such as a link navigation or a different form being submitted.
- Line 160 runs only for callers that pass `state`; the search page does not.
- A changed `formMethod` default is not among the mutants and could not be detected here: the search page passes `formMethod: 'GET'`.

Across all callables 18 of 28 mutants were detected.

## How often the hook is recorded

Browser recordings of `useIsPending`, counted by session reports with one search bar on the home page:

| Step | As shipped | With `StrictMode` added |
|---|---|---|
| Page load | 4 | 8 |
| Client-side search submission | 7 | 14 |

Epic does not use `StrictMode`; it was added to a scratch copy for the second column. Identical observations collapse into one candidate, and retention keeps two candidates for calls with the same arguments and effects. An idle render on another page can therefore use up the slots before a pending one is seen, so the pilot records the pending workflow first. An application developer has no such control, which matters for later tickets.

## Browser latency

Four five-pair runs on the final analysis code, against the [adopted budget](responsiveness-budget.json). Values are added medians in milliseconds.

| Run | Cold page (2000) | Navigation (100) | Visible edit (2000) | Budget |
|---|---:|---:|---:|---|
| [1](epic-external-latency/run-1.json) | 1,144 | 93 | 2,996 | Fail |
| [2](epic-external-latency/run-2.json) | 945 | 70 | 1,540 | Pass |
| [3](epic-external-latency/run-3.json) | 977 | 56 | 1,367 | Pass |
| [4](epic-external-latency/run-4.json) | 893 | 65 | 1,361 | Pass |

The result is mixed: one run failed and three passed. The machine was not idle: an unrelated job ran during at least the last three runs, and run 1 ended with the highest load average (13.5). No run was made on an idle machine, so this does not show that the budget is reliably met. An earlier run, before `046ea63`, added 4,248 ms per visible edit.

`main` at `0867957` does not meet the edit budget. In a separate interleaved comparison under load (two rounds of four edits each), a visible edit took 10.6–14.3 s on `main`, 2.3–3.6 s on this branch without declarations, 2.4–3.5 s with them, and 0.2–0.3 s with ReplayLock disabled. The cost came from a check that re-read a whole file for every variable. Declaring the hooks added no measurable cost to an edit.

Navigation was compared the same way, with nine loads of the search page in each of three rounds. Median times were 79–139 ms with both hooks declared, 77–138 ms on this branch without declarations, and 112–177 ms with ReplayLock disabled. The spread between rounds is larger than any difference between variants, so no cost can be attributed to the declarations.

## Review time

`humanReviewMs` is null: review was scripted.
