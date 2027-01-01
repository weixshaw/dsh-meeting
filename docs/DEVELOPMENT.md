# Development

## Toolchain

- Node.js 24 (the DSH runtime ships a compatible Node).
- pnpm 11.28.5, pinned by `packageManager` and `pnpm-lock.yaml`.
- The model-free quality gate (`.github/workflows/quality.yml`) runs on hosted Linux: its checks are architecture-neutral. The same `pnpm check` runs on a hosted macOS runner nightly and on demand (`.github/workflows/macos-quality.yml`), so macOS coverage stays while a starved hosted macOS queue cannot block a pull request. The engine, the Swift sidecars and the downloaded ONNX Runtime are macOS-only at runtime in this fork, and the model-bound checks that exercise the re-cut or speaker separation need the Apple Silicon runtime. The native bundles are built by the dedicated macOS workflow.

```sh
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` is the read-only quality gate: ESLint, Prettier and `pnpm test:offline`. The offline suite never loads local model files. Use `pnpm build:client` after changing anything under `src/client/`; `pnpm test:offline` includes a bundle-freshness test.

## Test entry points

`tools/run-tests.mjs` is the single runner for assertion-based checks:

```sh
pnpm test:offline                         # deterministic; model checks are skipped
pnpm test                                 # may run checks against models/ when present
node tools/run-tests.mjs --models /path/to/models
node tools/run-tests.mjs --only contracts
```

Checks needing models declare `needs: ['models']`. Tests that spawn the engine pass `--no-auto-models` (or set `DSH_MEETING_NO_AUTO_MODELS=1`) so the startup model download never writes into a throwaway models directory. Rehearsal scripts are intentionally outside the asserting runner: `tools/test-diarize.js` prints what a model heard from a recording and a model directory, and `tools/test-refine.js` rehearses the second-pass refinement against a running HTTP engine without writing anything (`ASR_BASE_URL=http://127.0.0.1:8000 node tools/test-refine.js <meeting-dir> [prompt]`; `ASR_MODEL` and `ASR_TIMEOUT_MS` are optional).

The host's fixed delays — poll intervals, retry backoffs, the model-timeout floor, restart delays — go through `scaled()` in `host/clock.js`. A test of those loops sets `DSH_MEETING_TIME_SCALE=0.05` before it starts the loop, and every delay shrinks twentyfold with its ratios intact, so a retry ladder that takes half a minute in production is over in a second. Production leaves the variable unset; a value above 1 is ignored. A test that asserts something does *not* happen waits a fixed two polls at that scale rather than a wall-clock second.

Test locations/roles:

| File or pattern | Role |
|---|---|
| `tools/test-contracts.mjs` | shared constants, file names, platform defaults and single-source invariants |
| `tools/test-auth-contract.mjs` | authenticated host capability route, browser token refresh and authenticated host/browser engine clients |
| `tools/test-http-contract.mjs` | engine origin/CORS policy, route matching, paging and JSON body limits |
| `tools/test-meeting-paths.mjs` | meeting-id traversal refusal, re-cut lookup, transcript normalization and target resolution |
| `tools/test-meeting-info.mjs` | meeting metadata (`meeting.json` bounds, tag splitting, atomic merge), full-text search with snippets/facets and the four export formats on a temporary meetings root |
| `tools/test-meeting-work.mjs`, `tools/test-persistence-merge.js` | exclusive meeting leases, complete transcript/translation merges and atomic replacement |
| `tools/test-docs.mjs` | README tone guardrails, macOS-only wording, release-reference link and local Markdown targets/headings |
| `tools/test-asr-settings.mjs` | recognition-engine settings defaults and normalisation, engine-aware readiness, WAV encoding and language-tag mapping without a model or server |
| `tools/test-http-recognizer.mjs` | the HTTP recogniser against a loopback stub server: multipart request shape, model discovery and its retry, error and hang handling |
| `tools/test-caption-queue.mjs` | the caption queue: the bound on waiting audio, drop-oldest for a live microphone, flow control for an import, an import's parallel recognition with in-order commit, sealing with captions still queued |
| `tools/test-clock.mjs` | the host's time scale: delays shrink with their ratios and never grow |
| `tools/test-stale-sidecars.mjs` | the stale-sidecar sweep matches leftover helpers but never the engine's own command line |
| `tools/test-runtime-state.mjs` | per-runtime state independence, service-owned re-cut/separation state, `/state` field contract, bounded captions and fallback settings |
| `tools/test-translate-state.mjs` | retry/progress/backfill bookkeeping and manual retranslation job lifecycle without an engine or model |
| `tools/test-minutes-state.mjs` | minutes request/generation/error handshake, directory scoping and meeting deletion cleanup |
| `tools/test-refine-state.mjs` | refinement reservation, monotonic progress, skip/failure records and revision |
| `tools/test-download-state.mjs` | model-download busy flag, progress, completion and failure |
| `tools/test-system-audio-state.mjs` | sidecar-owned remote-audio handshake, token revocation and helper readiness states |
| `tools/test-macos-platform.mjs` | sidecar paths, macOS version gates, manifest protocol check and the Apple Silicon re-cut gate |
| `tools/test-ort-runtime.mjs` | downloaded ONNX Runtime location and completeness check |
| `tools/test-capability-cache.mjs` | `/state` capability probe cache: TTL reuse, expiry and explicit invalidation |
| `tools/test-workflows.mjs` | workflow guardrails: Linux pull-request gate, scheduled macOS coverage and standard hosted runners only |
| `tools/test-client-modules.mjs` | browser-free i18n, formatting, speaker-key and HTTP-boundary contracts |
| `tools/test-client-bundle.mjs` | checked-in `client.js` equals a fresh build from `src/client.js` |
| `tools/test-client-wiring.mjs` | the feature modules under `src/client/` reference only declared or imported names, and the page hands each factory what it destructures |
| `tools/test-client.cjs`, `tools/test-client-render.js` | loader/wiring and offline rendered page regression |
| `tools/test-notices.mjs`, `tools/test-resampler.mjs`, `tools/test-remote-mixer.mjs` | extracted client behaviour tested directly |
| `tools/test-settings-version.mjs`, `tools/test-mic-settings.mjs`, `tools/test-overlay-setting.mjs` | settings migrations/defaults/patches |
| `tools/test-minutes-*.js` | minutes structure, verification, linking and writes |
| `tools/test-ai-carry.js` | AI correction token edits projected across re-cut ids, splits, merges and file round-trip |
| `tools/test-ai-loop.js`, `tools/test-ai-giveup.js`, `tools/test-translation-binding.js` | AI correction lifecycle, stopping after a failed correction budget, and meeting/text/ticket binding for late translation results |
| `tools/test-voiceprints.js` | voiceprint normalization, enrollment merge, source isolation, margin/threshold and public-vector rules |
| `tools/test-voiceprints-model.mjs` | real-model enroll, swapped-id meeting rematch and live matching |
| `tools/test-diarize-align.js` | frame-to-caption majority, tie, coverage, confidence and renumbering rules |
| `tools/test-diarize-models.mjs` | all model files plus shared ONNX Runtime required; pinned SHA-256 check |
| `tools/test-fast-ahc.mjs` | optimized centroid-linkage AHC matches the original labels on seeded inputs and reports progress |
| `tools/test-diarize-worker.mjs` | 116 s repeated audio through the real worker; staged progress, event-loop responsiveness, two-speaker parity, idle timeout and cancellation |
| `tools/test-diarize.js` | manual model rehearsal for the accuracy-first pipeline (prints turns and aligned caption labels) |
| `tools/test-restore-speaker-names.js` | restart restore order: final speaker/track fields merged before saved source-local names are applied |
| `tools/benchmark-diarization.js` | manual longer-run benchmark; reports RTF and sampled peak RSS |
| `tools/test-*.mjs` / `tools/test-*.js` | domain, engine, host and protocol checks |

## Test-driven change pattern

1. Add or adjust a test and watch it fail for the intended reason.
2. Make the smallest implementation change that passes it.
3. Rebuild the client when its source changed.
4. Run the focused test, then `pnpm check`.

For a UI bug, first see whether a pure helper can cover the rule; otherwise extend the offline render test. For an endpoint change, add/extend the engine or host contract test rather than testing only a route helper.

## Client source layout

`src/client.js` is the DSH loader entry: the page's own state hook and layout, the module wiring and the slot registration. Under `src/client/`, pure modules import freely, while the feature factories (`transport.js`, `hooks.js`, `transcript.js`, `settings.js`, …) take React and the engine API as parameters and are wired in the page entry. `tools/test-client-wiring.mjs` checks that wiring and that every referenced name is declared or imported. New pure logic belongs in its own module with a direct unit test. Component view extraction should preserve the single-argument `require('react')` factory contract and the top-level loader registration; do not introduce native ESM/import maps into the shipped browser bundle.

The generated bundle is intentionally unminified so stack traces and the existing structural checks remain meaningful.

## Native checks and manual work

- `bash scripts/build-macos-sidecars.sh` rebuilds `MeetingOverlay.app` and `SystemAudio.app` as universal binaries (needs the Xcode Command Line Tools); without `MACOS_SIGN_IDENTITY` the result is ad-hoc signed.
- The helper bundles are built and signed by `.github/workflows/macos-sidecars.yml`.
- `tools/test-engine-host.mjs`, `tools/test-engine-restart.mjs` and `tools/test-translate-loop.js` exercise real host/engine protocol flows and are part of the offline suite.

See [ARCHITECTURE.md](ARCHITECTURE.md) for ownership rules and [DATA_FORMATS.md](DATA_FORMATS.md) for persistent compatibility constraints.
