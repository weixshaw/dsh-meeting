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
- `project` and `tag` filter on exact values (`tag` ignoring case); `from`/`to` are `YYYY-MM-DD` ISO days compared against `startedAt`.
- → `{ meetings: Hit[], facets: { projects: string[], tags: string[] } }`, `Hit = Summary & { matches: number, snippet: string|null }`, newest first, at most `limit` (1-200, default 50). `snippet` is the first caption containing `q` with about 40 characters on each side. `facets` lists the distinct projects and tags across all saved meetings for the filter controls. A request without any filter lists meetings without hit counts.

## Export

`GET /meetings/export?id=&format=md|json|srt|txt` → a download:

- `Content-Disposition: attachment; filename="<ascii fallback>"; filename*=UTF-8''<encoded>`; the file name is the sanitised title (or the id) plus the extension.
- `md`: title, date, duration, project, tags, speakers and notes, then transcript lines `[m:ss] Speaker: text` with the display text (AI-corrected, else refined, else raw) and translation lines beneath when present, then the minutes when present.
- `json`: `{ id, info, startedAt, durationSeconds, meta, speakers, captions, minutes }` with the same caption list the page shows (names, translations and AI corrections applied).
- `srt`: one cue per caption (`HH:MM:SS,mmm`) carrying the raw `text`.
- `txt`: `[m:ss] Speaker: text` lines with the raw `text`.

## Recognition

| Route | Shape |
|---|---|
| `POST /recognition/test` | body `{ baseUrl?, model? }` (fall back to settings) → `{ ok: true, models: [{id, model_type}], picked: string\|null, ms }` or `{ ok: false, error, ms }` with HTTP 200 so the page can show the message. `picked` is the explicit `model` when given, else the auto-discovered one |
| `GET /state` | `recognition: { engine, ready, reason, baseUrl, model }` and `refine: boolean`, the capability flag the page gates the Refine button on (it replaces the former model-specific flag) |

## Refinement

With `asrEngine: 'openai-http'` the post-meeting pass re-transcribes each caption's
span (±0.2 s) through the same server, one request per caption, with `refinePrompt`
as the `prompt` field followed by `上一句：<previous line>` as context, then attaches
the result as `refined` beside the unchanged `text` after the hallucination and
length-ratio filters. `POST /refine` works for the live meeting and for any saved
meeting and answers `refine-unavailable` (400) when the engine is SenseVoice or not
ready; `refine` and `refineMaxMinutes` keep their meaning (`off`, `no-model` and
`too-long` skip codes are reported in `state.skipped`).
