# Visible-edit latency, measured in the page

ReplayLock adds about 2.0–2.2 s to a visible edit in Epic Stack, just over the [2,000 ms budget](responsiveness-budget.json). Four of four runs miss it. The passing #109 runs depended on a timing error in the benchmark ([#137](https://github.com/adammedford/replay-lock/issues/137)).

## The timing error

`scripts/bench-dev-browser.mjs` waited for the edited heading with Playwright's `waitFor`, which polls with growing gaps that settle at 500 ms. An edit that appeared just after a poll was reported at the next one.

Both timers were run on the same edits, without ReplayLock:

| Edit | Playwright | In the page |
|---|---:|---:|
| 1 | 902 | 456 |
| 2 | 888 | 446 |
| 3 | 418 | 404 |
| 4 | 907 | 417 |
| 5 | 913 | 452 |

This is why edits without ReplayLock seemed to take either 0.4 s or 0.9 s. Edits with it were hardly affected (8–10 ms in three edits), because the page reload shortly before the heading appears restarts the polling. The late baseline therefore made ReplayLock's added time look up to 0.5 s smaller.

## The change

- A `MutationObserver` in the page records when the heading appears, including after a full reload.
- Each trial records how busy the host was for one second before it started, and the load average.
- Reports use schema 2. Schema 1 evidence can still be checked, but its visible-edit values carry the error above.

Cold page and navigation are timed as before.

## Results

Epic Stack at `8473afd`, on an Apple M4 Pro with Node 22.19.0, using the final #109 code. Values are added medians in milliseconds over five pairs.

| Run | Cold page (2000) | Navigation (100) | Visible edit (2000) | Host busy before trials | Budget |
|---|---:|---:|---:|---:|---|
| [1](edit-latency-2026-12-24/run-1.json) | 1,357 | 79 | 2,205 | 12–26% | Fail |
| [2](edit-latency-2026-12-24/run-2.json) | 1,486 | 74 | 2,068 | 6–28% | Fail |
| [3](edit-latency-2026-12-24/run-3.json) | 1,157 | 83 | 2,004 | 4–11% | Fail |
| [4](edit-latency-2026-12-24/run-4.json) | 1,214 | 71 | 2,145 | 5–29% | Fail |

Edits without ReplayLock took 389–458 ms in all 20 trials. The added medians span 201 ms.

Run 3 was the quietest and missed by only 4 ms, so a run on an idle machine could pass. The result is that the current build sits at the limit, not that it is far over.

The [#72 final report](responsiveness-final.json) probably still passes when corrected: its edits with ReplayLock had a median of 2,044 ms, about 1.7 s above its fastest edit without it (369 ms).

The budget is unchanged. [#139](https://github.com/adammedford/replay-lock/issues/139) covers making analysis faster.
