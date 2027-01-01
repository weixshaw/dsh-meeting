# Architecture

This file describes ownership and dependency direction. Feature details and user-facing behaviour belong in the README files.

## Runtime topology

```text
DSH host process
  index.js ── host/* ── HTTP/JSON + WebSocket ── engine process
     │            │                               engine/server.js
     │            └─ DSH tools + LLM calls           ├─ routes/*
     └─ ctx.effect disposers                         ├─ runtime services
                                                     └─ native sidecars

DSH web page
  client.js (built artifact) ── REST/WS on loopback ── engine
       ▲
  src/client.js + src/client/*
```

- `index.js` is the host entry. It resolves state, cache and meeting paths, mints the per-launch engine capability, serves it to the DSH page from the authenticated same-origin route `/dsh-meeting/token`, starts the engine, wires translation/minutes loops and registers `meeting_*` tools. It contains no domain algorithm. The capability is never stored in plugin files or injected into HTML: an index transform can run before this plugin activates, whereas the route is available to the already-loaded page and can rotate after a reload.
- `client.js` is the browser bundle loaded through `window.__ModuleLoader__.load`. Its module ID must equal the package name. Its source is `src/client.js` plus `src/client/*`; build it with `pnpm build:client`. The bundle must run again on every evaluation because the loader invalidates the old factory for HMR.
- `engine/server.js` is the engine process: argument parsing, HTTP dispatch, the `/ingest` WebSocket and shutdown. It composes `engine/runtime.js`; it does not own meeting formats or job logic.
- `engine/routes/*` are transport adapters. They validate request shape, call runtime services and format responses. New business logic should not be added to a route unless it is genuinely HTTP-specific.
- `engine/runtime.js` is currently the composition root and shared state container for routes. Initial recording state lives in `engine/runtime-state.js`, and the `/state` projection is a pure function in `engine/state-view.js`. Re-cut, speaker separation, translation, minutes, refinement, remote-audio and download job state are owned by their services and exposed through views. Remaining flat fields describe the active recording session, its last speaker summary, and the published LLM route cache; they are shared projections rather than independent job flags. New background work should expose a narrow service API instead of adding more ad-hoc fields.
- Native sidecars (`sidecar/macos/**/*.swift`, built into `MeetingOverlay.app` and `SystemAudio.app`) draw the overlay and capture computer audio through a Core Audio process tap. They are separate processes with their own authenticated protocol; the system-audio helper is launched through LaunchServices so the recording permission is attributed to it rather than to DSH.

## Shared contracts

`lib/contracts.js` is the single source for:

- loopback host and default port;
- capture source IDs, per-source WAV names and `tracks.json`;
- meeting directory file names and re-cut-related minutes names;
- fresh-install settings defaults; `defaultSettingsForPlatform()` returns the same defaults on every platform (macOS is the only supported one, and computer-output capture is on by default).

It is pure data so both Node and the browser bundle can import it. Network response shapes and the full meeting snapshot still rely on documentation and tests rather than a runtime schema. Add a contract test before changing any field that crosses a process or survives on disk.

Other shared modules:

- `lib/minutes-verify.js`: deterministic citation checks, audit/digest helpers, prompts and rendering for verified minutes.
- `lib/ai-correction.js`: pure word/CJK-character diff and revised-text validation shared by the engine and host.
- `lib/cjk.js`: language-neutral CJK text helpers.
- `lib/paths.js` and `lib/platform.js`: Node-only path/platform resolution for the host.

## Engine services

`createRuntime(options)` constructs one runtime for one process. It currently exposes services by name:

| Service | Responsibility |
|---|---|
| `capture` | microphone/remote PCM ingest, the serial caption queue (bounded to `MAX_PENDING_SECONDS` of audio waiting for the recogniser), live captions, final transcript, and the optional second-pass refinement (`engine/lib/refine.js`) |
| `translate` | translation and live AI-correction queue, retries, automatic backfill window, stale-result guard and manual retranslation job state |
| `diarization` | background pyannote community-1 frame-level separation per source track, owns separation activity/progress, and applies aligned caption speaker reports |
| `voiceprints` | explicitly enrolled local speaker profiles, WeSpeaker embedding worker, opt-in low-priority newest-first live matching, and a separate match step for speakers already separated by diarization |
| `recut` | whole-meeting re-segmentation in a worker, owns re-cut activity/progress, and atomically replaces `recut/` |
| `minutes` | request/result handshake between the page and the host-owned minutes model call: request directory, generating flag, and last error |
| `refinement` | refinement pass reservation, progress, skip/failure record and completion revision |
| `download` | model-download busy flag, label, byte progress and result |
| `sidecars` | overlay and system-audio child processes; owns the remote-audio port, per-launch token and readiness object |
| `capabilities` | model/runtime availability reported to the page |
| `meetingWork` | exclusive per-meeting write leases; refine, diarize, re-cut, voiceprints and manual retranslation hold one across awaits, while synchronous edits check it before writing |
| `store`, `names`, `settingsStore` | narrow adapters over meeting files, the speaker name book and settings persistence |

All HTTP routes except `/health` and the helper-token `/system-audio/status`
require the engine capability, as a bearer header from the page/host or the
`token` query parameter used by the native overlay. CORS and Origin checks remain
a second boundary; they are not authentication. `host/engine-client.js` and
`src/client/api.js` attach the bearer header, while the overlay and `/ingest`
WebSocket use a query token because browser WebSocket clients cannot set a
header. The browser fetches the capability from the authenticated DSH route,
refreshes it once after a 401, and keeps it out of ordinary HTTP URLs. The token
reaches the engine and the overlay through their child environment
(`DSH_MEETING_TOKEN`), not argv.

Concurrency rules:

- CPU-heavy ONNX work runs in worker threads or separate processes; HTTP handlers should not block on it. Recognition requests to an external server are made only from the caption queue: one segment at a time for a live recording; an import may keep up to the recogniser's `concurrency` requests in flight and commits the answers in segment order whatever order they arrive in.
- Long background jobs publish progress through `runtime.broadcast` and `/state`, not through a request held open until completion.
- Engine files use temporary paths and replace/rename for settings, minutes and re-cut output where a crash could otherwise leave a partial result.
- `engine/meeting-files.js` reads raw and final transcripts as a union (final fields win per caption). `withLiveCaptions()` overlays the live objects, and full-file writers use it or the complete stored transcript; the bounded UI window is never the only input to a persistent rewrite. Translation and AI sidecars merge with what is already on disk and replace through `engine/lib/atomic-file.js`.

### Recognition engines and refinement

`engine/lib/asr.js` owns the recogniser seam. Both engines implement `{ transcribe(samples, lang) → {text, lang} }` behind the same Silero VAD segmenter: `createRecognizer` runs SenseVoice through sherpa-onnx-node, `createHttpRecognizer` posts each segment as a WAV to an OpenAI-compatible transcription server, and `createRecognizerFor` picks one from the engine settings. `transcribe` is awaited by every caller, so the pipeline never depends on it being synchronous.

`engine/lib/recognition.js` is the engine-aware readiness the start gate, `/state` and the download plan read (`recognitionStatus`), while `modelStatus().core` stays a report about the SenseVoice files for the Models tab. `engine/lib/vad-availability.js` answers the one question both engines share, kept free of the download imports so a worker can ask it.

The live pass queues segments in `capture.submit` and transcribes them one after another, so captions stay in the order the VAD produced them and the recogniser is never asked for two segments at once. An import is the exception: a recogniser that advertises a `concurrency` (the HTTP one, `HTTP_CONCURRENCY`) is asked for that many segments at once, which is what a batching server is for, and the answers are still committed from the front of the pipeline in VAD order, so `state.seq`, `transcript.jsonl` and the page see one order however the server answers. The audio waiting there is bounded (`MAX_PENDING_SECONDS`, counted over what waits and what is in flight for an import): a live recording gives up its oldest waiting segments past it — `/state` carries the count as `droppedCaptions`, and the recording keeps every word for a re-cut — while an import is asked over its own socket to stop sending (`{type: 'flow', running: false}` on `/ingest`) until the recogniser has caught up, so a file streamed faster than it transcribes never piles up. `stop` drains the queue before sealing the meeting — within `DRAIN_TIMEOUT_MS` for a live recording, and for an import until three recogniser failures in a row — and whatever still waits is given up on rather than appended to a meeting that is already being finalized. The re-cut worker receives a `recognizerConfig` snapshot through `workerData` and builds the same recogniser.

`engine/lib/refine.js` is the post-meeting second pass: every caption's audio span (±0.2 s) is recognised again through the same recogniser, one request per caption, with `refinePrompt` as the standing prompt and the previous line as context. `refineAvailable` requires a ready `openai-http` engine, so under SenseVoice the capability is false and `/state` reports `refine: false`. `assignRefined` attaches the surviving candidates as `refined` beside the untouched `text` after the boilerplate/hallucination and length-ratio filters, and the candidates are also written to `transcript.whisper.jsonl` (the file name is kept for compatibility).

## Meeting library

`engine/meeting-info.js` owns the user metadata of a meeting (`meeting.json`: title, project, tags, notes, `updatedAt`), bounding every field and replacing the file atomically through `writeMeetingInfo`; `engine/meeting-search.js` reads every meeting in full on each request to answer a case-insensitive literal query with hit counts, snippets and the project/tag facets; `engine/meeting-export.js` renders one meeting as Markdown, JSON, SRT or plain text and builds the `Content-Disposition` filename. The routes live in `engine/routes/meetings.js` (`GET /meetings` carries `info` and prefers the user's title, `GET /meetings/search`, `GET /meetings/export`, `PATCH /meetings/info`) and reach these modules through the `store` adapter in `runtime.js` (`summary`, `search`, `facets`, `writeInfo`). Metadata edits are refused while a job holds the meeting's lease. Shapes are documented in [MEETING_API.md](MEETING_API.md).

## Host responsibilities

`host/engine-process.js` spawns, monitors and stops the engine. `host/engine-client.js` is the only HTTP/JSON client used by host loops; its base URL uses the shared host/port contract. `host/llm.js` wraps DSH model discovery and calls. `host/translate-loop.js`, `host/retranslate-loop.js` and `host/minutes.js` run host-side jobs against the engine API. `host/tools.js` exposes transcript/minutes tools to DSH.

Every timer, socket and child process is registered through `ctx.effect`. The disposer sets `lifecycle.disposed`; loops check it before re-arming timers or starting another HTTP request. Do not create import-time side effects in host modules.

## Client responsibilities

`src/client.js` is the DSH loader entry: the page's own state hook and layout, the module wiring and the slot registration. Everything else lives under `src/client/`, in two kinds of modules.

Pure modules, which import freely:

- `i18n.js`: three dictionaries and translator fallback;
- `format.js`, `speakers.js`: display and speaker-key helpers;
- `api.js`: the browser HTTP boundary, injectable for tests;
- `notice-policy.js`: notice lifetime/signature rules;
- `resampler.js`, `capture-worklet.js`: audio resampling and the worklet source;
- `text-view.js`: transcript highlights, translation lines, minutes markdown and skip-reason rendering with injected React/theme dependencies;
- `initial-settings.js`: the subset shown before `/settings` answers, derived from shared defaults.

Feature factories, which take what they cannot import (React, the engine API, the modules before them) and are wired in order in the page entry:

- `transport.js` (`/state` store, poller, socket), `microphone.js` (capture for voiceprint matching);
- `primitives.js` (buttons, tabs, chips, field rows), `hooks.js` (one hook per concern);
- `transcript.js` (dialogue view, player bar), `minutes-view.js` (minutes and outline), `notes-qa.js`, `library.js`;
- `actions.js` (status strip, quick controls, speaker menu), `masthead.js` (title bar, tabs, search, footer), `settings.js`, `layout.js`.

A factory destructures only what the page hands it; `tools/test-client-wiring.mjs` checks both directions, because nothing else does (ESLint's `no-undef` is off and the render test does not reach every line).

The page receives React from the DSH loader factory through `require('react')`. Extracted modules must not add their own bare runtime imports. The root bundle must remain a self-contained non-module script.

## Compatibility boundaries

These are public contracts and require an explicit migration rather than a cleanup rename:

- DSH bundle metadata in `package.json`, root exports and the client module ID;
- loopback port default and endpoint paths consumed by host tools, tests and the page;
- meeting directory layout, JSONL fields, speaker keys and settings file version;
- native sidecar API and the macOS manifest protocol/hash checks.

See [DATA_FORMATS.md](DATA_FORMATS.md) for persistent formats and [DEVELOPMENT.md](DEVELOPMENT.md) for checks and test layout.
