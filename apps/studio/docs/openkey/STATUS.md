# Studio checkpoint · 1 January 2027

PR 1 merged. The following work continues on the Studio release branch. Keep the earlier PR 1 report below as historical evidence.

- **Verified on Mac** — The saved Full Access bot caused a blank renderer in 0.8.23. A disposable bot reproduces the crash. The 0.8.24 signed app opens the composer on the existing profile and loads Plugins. The real account shows automatic sync and the nearby phone service enabled. First computer control needs approval.
- **Local tests** — 849 passed, five optional MLX cases skipped. Thirteen packaged Electron suites passed after correcting stale setup fixtures, theme controls, window lifecycle and protected sign-in expectations. See [measurements](benchmarks.md) and [coverage](coverage.csv).
- **Routing** — Auto checks effort, speed, tools, images and context. A short, eligible request can use a configured loopback model. Limitless favors enough context for the whole handoff. Auto uses a versioned, closed Calendar plan only after Send in an eligible Mac project. Explicit models, attachments, selected connections and composite requests stay on the normal route. No personal calendar was queried for testing.
- **Plugins** — The shared toolkit handles partial availability and rechecks current service metadata, draft restrictions and grants. The phone-to-MCP test uses a local test server. Live third-party OAuth, a physical iPhone and every plugin combination remain unverified.
- **Release** — Developer ID signature verified. Public distribution depends on Apple notarization and Gatekeeper approval. Use the release procedure in the [Studio guide](../../README.md). Production licensing must cover the pinned Preemptive Prompter and OpenBot assets.
- **Next** — Test physical-device reconnect and revocation, live Calendar consent and cancellation, then extend the narrow plan contract and evaluate scoped catalog caching and cross-host recovery. Avoid inferring a full infrastructure migration from the loopback results.

## Historical PR 1 status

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
