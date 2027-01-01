# Studio PR 1 status

The PR 1 implementation is on `devin/1798803372-studio-reply-traces`. The benchmarked code head is
`c2101902056d98aae04482d4e3d4d527e0c70d26`; Studio remains local and has not been pushed.
No paid provider was called and no production service was enabled.

## Coverage

| Item | Status | Evidence |
| --- | --- | --- |
| Reply traces and Settings summary | `fixture-only` | `test/traces.test.cjs` and the focused harness trace test |
| Scripted send replay | `fixture-only` | 51 cases; correctness gate and N=30 benchmark |
| Preemptive invalidation | `fixture-only` | Exact-scope, local-day, expiry, cancel, and no-tool tests |
| Calendar range and mocked dispatch | `fixture-only` | `test/calendar.test.cjs`, 7/7 |
| Native EventKit on a real Mac | `implemented-untested` | Linux VM has no `xcrun`; no real Calendar access was attempted |
| Per-turn Draft-only | `fixture-only` | Phrase and tool-guard tests plus attempted-send replay cases |

The final local changes also include these ordered implementation commits:

1. Reply traces: `4b4b9812247eb7b30185afeb0d37293c48fafead`
2. Replay harness: `33e0648a5f5ce7a6c486a8f1e2cea57848b7bd07`
3. Preemptive invalidation: `40192f2983e7e3f0ff7e87481ff8294b0f44dcee`
4. Read-only Calendar slice: `a4406b57a64ce5d62659a35d10400048880210f1`
5. Draft-only guard: `c2101902056d98aae04482d4e3d4d527e0c70d26`

## Preemptive values retained

| Profile | Threshold | Delay | Pause | Paused threshold |
| --- | ---: | ---: | ---: | ---: |
| Balanced | 0.75 | 50 ms | 420 ms | 0.08 |
| Aggressive | 0.5 | 0 ms | 260 ms | 0.06 |

The existing draft expiry is 15,000 ms, `shortEditLimit` is 96 characters, and `draftLimit` is
100,000 characters. These values were documented, not changed.

## Verification

- Draft-only unit tests and N=1 replay gate: **4/4 passed**.
- Calendar, Phone, Auto-route, preemptive, Codex Cloud, ChatGPT search, webfetch, and trace tests:
  **57/57 passed**.
- `npm run build`: **passed**.
- The focused xvfb/DBus harness selection ended **4 passed / 12 failed**, so the harness check is not
  green. Tool-dependent failures reported: `Build the OpenCode CLI with npm run build:engine or set
  STUDIO_OPENCODE_BIN to a compatible executable.` `STUDIO_OPENCODE_BIN` is unset, `bun` is not
  installed, and `scripts/engine.cjs` invokes Bun. Synthetic replay coverage passed independently.
- Swift compilation and real-Mac EventKit testing were not possible on this Linux VM; `xcrun` is
  unavailable.
- The Connect Calendar UI was not visually rendered.

See [benchmarks.md](benchmarks.md) for the scripted-only benchmark evidence and
[coverage.csv](coverage.csv) for the PR 1 coverage ledger.
