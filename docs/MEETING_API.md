# Engine API additions

This fork extends the loopback engine API. Every route except `/health` needs the
per-launch bearer token, as before. Shapes here are the contract the page and the
tests share; `tools/test-meeting-info.mjs` pins them.

## Meeting metadata

Each meeting directory may hold `meeting.json` (`MEETING_FILES.info`), written only
through the engine and replaced atomically:

```json
{ "title": "", "project": "", "tags": [], "notes": "", "updatedAt": "2026-12-20T00:00:00.000Z" }
```

| Route | Shape |
|---|---|
| `GET /meetings` | `{ meetings: Summary[] }` — `Summary` gains `info: {title, project, tags, notes, updatedAt}` (always present, empty when unset) and `title` now prefers `info.title` over the minutes heading |
| `PATCH /meetings/info` | body `{ id, title?, project?, tags?, notes? }` → `{ ok: true, info }`. Unknown id 404, a busy meeting 409. Bounds: title 200, project 100, 20 tags × 40 chars, notes 20000; strings trimmed, tags deduplicated and lower-cased only for comparison |

## Search

`GET /meetings/search?q=&project=&tag=&from=&to=&limit=`

- `q` matches caption text (raw, refined, AI-corrected), minutes text, title, project, notes and tags; case-insensitive.
- `project` and `tag` filter on exact values (`tag` ignoring case). `from`/`to` compare `startedAt` against inclusive `YYYY-MM-DD` calendar dates in the engine’s local time zone.
- → `{ meetings: Hit[], facets: { projects: string[], tags: string[] } }`, `Hit = Summary & { matches: number, snippet: string|null }`, newest first, at most `limit` (1-200, default 50). `snippet` is the first caption containing `q` with about 40 characters on each side. `facets` lists the distinct projects and tags across all saved meetings for the filter controls. A request without any filter lists meetings without hit counts.

## Minutes generation handshake

| Route | Shape |
|---|---|
| `POST /minutes/generate` | body `{ id?: string }` → 202 `{ requested: true, dir }`; 409 `already-generating` while a run is pending; 404 `no-such-meeting`. Marks `minutesGenerating` immediately and `minutesRequest` increments |
| `POST /minutes/generating` | body `{ generating: boolean }` → `{ generating }`; the host sets it around its run, and setting false also clears cancelling/progress |
| `POST /minutes/progress` | body `{ stage: 'draft' \| 'verify', done, total }` → `{ progress }`; bounded progress for the generating button, exposed as `minutesProgress` in `/state` and ignored when no run is generating |
| `POST /minutes/cancel` | empty body → `{ cancelling }`; sets `minutesCancelling` while a run is generating. The host aborts its in-flight model calls and reports `/minutes/generated` with `{ dir, cancelled: true }`, which clears generating/cancelling/progress without recording an error |
| `POST /minutes/generated` | body `{ dir?, error?, cancelled? }` → `{ ok: true }`; consumes the matching manual request, records an error or clears it on success/cancellation, and exports fresh minutes to the notes folder |

## Minutes folder and classification

| Route | Shape |
|---|---|
| `POST /minutes/export` | body `{ ids?: string[] }` → `{ dir, exported: [{id, path}], skipped: string[] }`; every meeting with minutes, or only `ids`. 400 `no-minutes-dir` when `minutesDir` is unset. Also run by the engine itself after `/minutes/generated` and after `/meetings/info` changes a filed meeting |
| `POST /meetings/info` | Same body and answer as `PATCH`; the host's classifier uses it. `classified: true` is set by the classifier and returned in `summary.info.classified` |

## Import

The page streams an uploaded audio file over `/ingest` as 16 kHz PCM16 frames after `POST /start`, first sending the control frame `{type: 'meta', name}`; the engine records `name` as `importedFrom` in `meta.json`, which `meetingSummary` returns, and the library shows it as an 导入 badge. The engine answers on the same socket with `{type: 'flow', running: false}` when more than a minute of the file is waiting for the recogniser and `{type: 'flow', running: true}` once half of it is transcribed; the sender holds its frames in between, so an import is never cut short the way a live recording drops its oldest waiting captions. Nothing else differs from a microphone recording.

## Turns

`/state.turns` and the detail response's `turns` come from `engine/meeting-turns.js`: consecutive captions with the same speaker key (speaker, else recording track) merge while the pause stays under 45 s. A turn is `{ id: 't0001', source, speaker, name, t0, t1, count, text, captionIds, translations }`; `text` prefers an accepted AI revision and closes up CJK spacing.

## Export

`GET /meetings/export?id=&format=md|json|srt|txt` → a download:

- `Content-Disposition: attachment; filename="<ascii fallback>"; filename*=UTF-8''<encoded>`; the file name is the sanitised title (or the id) plus the extension.
- `md`: title, date, duration, project, tags, speakers and notes, then the dialogue — one `**[m:ss] Speaker** paragraph` block per turn (display text, translations beneath) with a blank line between turns — then the minutes when present.
- `json`: `{ id, info, startedAt, durationSeconds, meta, speakers, captions, turns, minutes }` with the same caption list the page shows (names, translations and AI corrections applied) and its turn grouping.
- `srt`: one cue per caption (`HH:MM:SS,mmm`) carrying the raw `text`.
- `txt`: one `[m:ss] Speaker: paragraph` line per turn (display text).

## Recognition

| Route | Shape |
|---|---|
| `POST /recognition/test` | body `{ baseUrl?, model? }` (fall back to settings) → `{ ok: true, models: [{id, model_type}], picked: string\|null, ms }` or `{ ok: false, error, ms }` with HTTP 200 so the page can show the message. `picked` is the explicit `model` when given, else the auto-discovered one |
| `GET /state` | `recognition: { engine, ready, reason, baseUrl, model }`, `refine: boolean` (the Refine capability) and `turns: Turn[]`, the live meeting's captions grouped into speaker turns |

## Refinement

With `asrEngine: 'openai-http'` the post-meeting pass re-transcribes each caption's
span (±0.2 s) through the same server, one request per caption, with `refinePrompt`
as the `prompt` field followed by `上一句：<previous line>` as context, then attaches
the result as `refined` beside the unchanged `text` after the hallucination and
length-ratio filters. `POST /refine` works for the live meeting and for any saved
meeting and answers `refine-unavailable` (400) when the engine is SenseVoice or not
ready; `refine` and `refineMaxMinutes` keep their meaning (`off`, `no-model` and
`too-long` skip codes are reported in `state.skipped`).
