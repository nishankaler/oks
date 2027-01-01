# Studio PR 1 replay benchmarks

Both runs use `scripts/replay-bench.cjs --runs=30 --latency-ms=2`, warm scripted requests, and the
`scripted-local-fixture` provider (`liveProvider: false`). The fixed 2 ms latency is synthetic.
These are fixture-only measurements, not live-provider or real-Mac results, and they do not measure
paid calls.

| Run | Code revision | Cases | Repetitions per case | Node | Machine |
| --- | --- | ---: | ---: | --- | --- |
| Baseline (reply traces only) | `4b4b9812247eb7b30185afeb0d37293c48fafead` | 50 | 30 | v22.24.0 | Linux x64 |
| PR 1 code head | `c2101902056d98aae04482d4e3d4d527e0c70d26` | 51 | 30 | v22.24.0 | Linux x64 |

Inputs were reparsed from `/home/ubuntu/shots/studio-pr1-baseline.json` and
`/home/ubuntu/shots/studio-pr1-head.json`. The benchmark JSON stores per-case summaries rather than
all 30 raw observations. The table re-applies nearest-rank selection: the median column is the
nearest-rank median of case medians; the p95 column is the nearest-rank p95 of case p95s. This is a
summary across scenario cases, not a pooled raw-observation percentile. Each eligible case has
30 repetitions, so its own p95 is defined. Cancellation is represented by one case; its row shows
that case's N=30 percentile.

| Span or count | Eligible cases baseline → head | Baseline median | Baseline p95 | Head median | Head p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Submit (ms) | 50 → 51 | 0 | 0 | 0 | 0 |
| Routed (ms) | 50 → 51 | 0 | 1 | 0 | 0 |
| Ack (ms) | 50 → 51 | 0 | 1 | 0 | 0 |
| First text (ms) | 47 → 48 | 5 | 8 | 5 | 8 |
| First tool dispatch (ms) | 34 → 36 | 3 | 4 | 3 | 5 |
| First tool result (ms) | 34 → 36 | 3 | 4 | 3 | 5 |
| Final (ms) | 50 → 51 | 5 | 9 | 5 | 8 |
| Cancelled (ms) | 1 → 1 | 5 | 5 | 5 | 5 |
| Model calls per case | 50 → 51 | 2 | 3 | 2 | 3 |
| Tool calls per case | 50 → 51 | 1 | 2 | 1 | 2 |
| Writes per case | 50 → 51 | 0 | 0 | 0 | 0 |
| Successful sends per case | 50 → 51 | 0 | 0 | 0 | 0 |

The case mix changed: the head adds a computer-typing negative case and makes the negative-send case
attempt two outbound sends. Both attempts return the exact Draft-only error and produce zero actual
sends. Because of those added cases, the table is evidence of behavior and timing, not a controlled
performance claim against an identical workload. Cross-scenario count quantiles can hide rare
intentional effects: the edited-draft case asserts one write and exactly one send, while both
negative cases assert zero successful sends.

## Mac routing follow-up, 1 January 2027

Ran `node scripts/replay-bench.cjs --runs=30 --latency-ms=2` on Darwin arm64 with the scripted local provider. All 51 cases passed 30 times on each revision. Times below are the median of per-case medians in milliseconds. They include the artificial provider delay.

| Revision | First text, 48 cases | First tool result, 36 cases | Final, 51 cases |
| --- | ---: | ---: | ---: |
| 4115a384763daa18809cd62bdd93e48f81386dd4 | 6 | 3 | 6 |
| a80f905c259403570136ca5c90183f7460c6774a | 6 | 4 | 7 |

The full replay showed no overall latency win. The 1 ms increases warrant repeated controlled measurement before attributing a cause. Separately, a synthetic 96-model catalog benchmark measured 0.204 ms before and 0.123 ms after reusing normalized model specs, median of nine alternating batches of 60 decisions. Neither experiment measured real provider response time.

The direct Calendar test makes one consented fixture read with no provider calls. The long-context fixture avoids a separate compaction call when an eligible target can fit the full input. The loopback plugin test exercises selection from a paired-phone request, one approved dispatch, and zero calls on rejection or revocation.
